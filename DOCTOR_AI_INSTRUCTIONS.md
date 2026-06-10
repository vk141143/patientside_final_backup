# Doctor-Side App — Full Integration Instructions & System Summary

> Last updated: July 2025
> Patient app: `patient_side_doctor_app`

---

## PART 1 — HOW CONSULTATION REQUESTS WORK (Critical for Doctor Side)

### The `consultation_requests` Table

Every consultation — whether from the normal flow OR voice assistant — creates a row here:

```
consultation_requests
├── id              → UUID — the request ID
├── patient_id      → Firebase UID of the patient
├── patient_name    → Patient display name
├── specialty       → e.g. "General Physician"
├── description     → Symptom description / "Detected via voice assistant"
├── duration        → sinceWhen answer — "Today", "2–3 Days", "1 Week" etc.
├── severity        → null (voice) or set by manual flow
├── report_url      → null (voice) or uploaded file URL
├── status          → 'searching' → 'accepted' → 'cancelled' / 'timeout'
├── call_type       → 'chat' or 'video'   ← IMPORTANT: doctor must check this
├── consult_mode    → 'instant' or 'available'
├── fee             → fetched from admin_pricing table
└── doctor_id       → null initially, filled when doctor accepts
```

### How Doctor Side Should Listen

```typescript
// Subscribe to new searching requests matching doctor's specialty
supabase
  .channel('incoming_requests')
  .on('postgres_changes', {
    event: 'INSERT',
    schema: 'public',
    table: 'consultation_requests',
    filter: `status=eq.searching`
  }, (payload) => {
    const req = payload.new;
    // Filter by specialty on client side
    if (req.specialty === doctorSpecialty || req.specialty === 'General Physician') {
      showIncomingPopup(req);
    }
  })
  .subscribe();
```

### Doctor Accept Flow

```typescript
// When doctor taps Accept:
await supabase.from('consultation_requests')
  .update({ status: 'accepted', doctor_id: doctorFirebaseUID })
  .eq('id', requestId);

// Then create chat_session:
await supabase.from('chat_sessions').insert({
  consultation_id: requestId,
  doctor_id: doctorFirebaseUID,
  doctor_name: doctorName,
  patient_id: req.patient_id,
  patient_name: req.patient_name,
  specialty: req.specialty,
  status: 'active',
  call_type: req.call_type,   // ← 'chat' or 'video' — route accordingly
  started_at: new Date().toISOString(),
});
```

### ⚡ IMPORTANT: call_type Routing on Doctor Side

After doctor accepts and creates the chat_session, check `call_type`:

```typescript
if (req.call_type === 'video') {
  // Create video room and navigate to video call screen
  navigateToVideoCall(sessionId);
} else {
  // Navigate to chat screen
  navigateToChat(sessionId);
}
```

The patient side already handles this — it polls for the session and routes to
video-call screen automatically if `call_type === 'video'`.

---

## PART 2 — VIDEO CALL FLOW

### How Video Call Works (Patient ↔ Doctor)

```
Patient taps "Video · ₹499" on AvailableDoctorsScreen
        ↓
INSERT consultation_requests  call_type='video'  status='searching'
        ↓
Doctor receives popup → taps Accept
        ↓
Doctor UPDATEs status='accepted', creates chat_session (call_type='video')
        ↓
Patient side polls chat_sessions → finds session with call_type='video'
        ↓
Patient navigates to VideoCallScreen with sessionId
        ↓
Doctor navigates to VideoCallScreen with same sessionId
        ↓
Both connect via Daily.co / Whereby room (created via create-video-room edge function)
```

### Video Room Creation

The `create-video-room` Supabase edge function creates a Daily.co room:

```typescript
// Call from doctor side after accepting video request:
const { data } = await supabase.functions.invoke('create-video-room', {
  body: { sessionId: chatSession.id }
});
const roomUrl = data.url; // e.g. https://your-domain.daily.co/room-xyz
```

Then insert the room URL into chat_sessions:
```sql
UPDATE chat_sessions SET video_room_url = roomUrl WHERE id = sessionId;
```

Patient side reads this URL and joins the same room.

### Video Call During Chat (Mid-session upgrade)

Doctor can invite patient to video during a chat session:

```typescript
// Doctor sends this system message:
await supabase.from('instant_chat_messages').insert({
  session_id: sessionId,
  sender_id: doctorUID,
  sender_role: 'doctor',
  type: 'system',
  content: `__video_call__:${videoSessionId}`,
  is_read: false,
});
```

Patient side listens for `__video_call__:` messages and shows a popup:
*"Dr. X is inviting you to a video consultation"* → patient taps Join → goes to VideoCallScreen.

---

## PART 3 — VOICE ASSISTANT FLOW (New)

The voice assistant on the patient home screen now directly inserts into `consultation_requests`. No manual form needed. Here's what happens:

```
Patient opens Voice Assistant
        ↓
Greeting TTS → Patient speaks symptoms → taps Stop
        ↓
Symptoms detected (keyword dictionary → Gemini AI fallback)
        ↓
TTS asks "since when?" → patient speaks → auto silence detection
        ↓
TTS shows recommendation + prices → patient says "talk now" or "browse doctors"
        ↓
Wallet check (fetches prices from admin_pricing table)
        ↓
If balance OK → INSERT consultation_requests:
  - specialty: matched from voice_symptom_keywords table
  - description: "Symptoms: fever, cough. Since: 2 days. Detected via voice assistant."
  - duration: sinceWhen answer
  - call_type: 'chat'
  - consult_mode: 'instant' or 'available'
  - fee: from admin_pricing
        ↓
Patient routed to MatchingScreen (instant) or AvailableDoctorsScreen (available)
        ↓
Doctor side receives via Realtime → same popup as normal flow
```

### voice_symptom_keywords Table (Admin Managed)

Admins add keyword rules at Admin Panel → Voice Keywords:

```sql
-- Structure:
voice_symptom_keywords (
  id        UUID,
  specialty TEXT,        -- "General Physician", "Dermatologist" etc.
  keywords  TEXT[],      -- ["fever","cough","cold","headache"]
  active    BOOLEAN,
  priority  INTEGER      -- lower = checked first
)
```

When patient says "I have fever and headache", the system matches against keywords
in priority order → assigns specialty → doctor of that specialty gets the request.

---

## PART 4 — AI CLINICAL DECISION SUPPORT

### What the AI Does

- Reads patient chat messages (symptoms only, PHI stripped)
- Suggests possible diagnoses
- Recommends medicines with dosage and duration
- Flags potential drug interactions
- Suggests follow-up timelines

### Edge Function: `ai-diagnosis-suggest`

Already created. Set this secret in Supabase Dashboard → Edge Functions → Secrets:
```
OPENAI_API_KEY = sk-...your-key...
```

### Doctor Chat Screen Integration

Add to doctor's chat component:

```typescript
const [aiSuggestion, setAiSuggestion] = useState<string | null>(null);
const [aiLoading, setAiLoading] = useState(false);
const [showAiPanel, setShowAiPanel] = useState(false);

const sanitizeForAI = (text: string): string =>
  text
    .replace(/\b[A-Z][a-z]+ [A-Z][a-z]+\b/g, '[PATIENT]')
    .replace(/\b\d{10}\b/g, '[PHONE]')
    .replace(/\S+@\S+\.\S+/g, '[EMAIL]');

const handleGetAISuggestion = async () => {
  const patientMessages = messages
    .filter(m => m.sender_role === 'patient' && m.type === 'text')
    .map(m => sanitizeForAI(m.content))
    .join('\n');

  if (!patientMessages.trim()) return;
  setAiLoading(true); setShowAiPanel(true);

  const { data } = await supabase.functions.invoke('ai-diagnosis-suggest', {
    body: { symptoms: patientMessages },
  });

  if (data?.suggestion) setAiSuggestion(data.suggestion);
  setAiLoading(false);
};
```

### AI Panel UI

```tsx
{showAiPanel && (
  <div className="mx-4 mb-3 bg-blue-50 border border-blue-200 rounded-2xl overflow-hidden">
    <div className="flex items-center justify-between px-4 py-2.5 border-b border-blue-200">
      <div className="flex items-center gap-2">
        <span>🤖</span>
        <span className="text-xs font-bold text-blue-700">AI Clinical Suggestion</span>
        <span className="text-[10px] bg-blue-100 text-blue-500 px-2 py-0.5 rounded-full">Advisory Only</span>
      </div>
      <button onClick={() => setShowAiPanel(false)}><X className="w-3.5 h-3.5" /></button>
    </div>
    <div className="px-4 py-3">
      {aiLoading ? (
        <div className="flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin text-blue-500" /><span className="text-sm text-blue-600">Analyzing...</span></div>
      ) : (
        <p className="text-sm text-blue-900 whitespace-pre-wrap">{aiSuggestion}</p>
      )}
    </div>
  </div>
)}

{/* Add this button in doctor chat toolbar */}
<button onClick={handleGetAISuggestion} disabled={aiLoading}
  className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-blue-500/10 text-blue-600 text-xs font-semibold hover:bg-blue-500/20 disabled:opacity-50">
  🤖 AI Suggest
</button>
```

---

## PART 5 — SYSTEM MESSAGES (Doctor ↔ Patient Chat Protocol)

These `type: 'system'` messages are used for real-time coordination:

| Content | Direction | Meaning |
|---|---|---|
| `__typing__` | Both | Typing indicator |
| `__timer_pause__` | Doctor → Patient | Doctor writing prescription, pause timer |
| `__timer_resume__` | Doctor → Patient | Resume timer |
| `__time_extended__:${seconds}` | Either | Timer extended by N seconds |
| `__writing_prescription__` | Doctor → Patient | Show "Doctor writing prescription..." |
| `__prescription_updated__` | Doctor → Patient | Show "Prescription Updated" banner |
| `__video_call__:${sessionId}` | Doctor → Patient | Video call invitation popup |

---

## PART 6 — COMPLETE SUMMARY OF ALL CHANGES MADE

### Voice Assistant (New Feature)
- `VoiceAssistantModal.tsx` — full voice flow: permission → greeting TTS → symptom listening (manual stop) → analyzing → since_when (auto) → suggestion (auto) → wallet check → DB insert → route
- Web Speech API as primary STT (free, Chrome/Android)
- Deepgram WebSocket as fallback (Firefox/Safari)
- Female voice TTS with 120ms cancel delay for consistency
- "I couldn't hear you" retry on no-speech
- **Directly inserts into `consultation_requests`** before routing — doctor side receives via Realtime instantly

### Admin: Voice Keywords Page (New)
- `VoiceSymptomKeywordsPage.tsx` — admin can add/edit/delete keyword rules per specialty
- Priority ordering — lower number = matched first
- Toggle active/inactive per rule
- Accessible at Admin → Voice Keywords

### Database: voice_symptom_keywords Table
- Run `supabase/voice_symptom_keywords_migration.sql` in Supabase SQL Editor
- Seeds default General Physician keywords (fever, cough, cold, headache etc.)

### Home Screen
- Voice Assistant toggle button (pill shape) beside notification bell
- Shows active state with pulsing dot

### Available Doctors Screen — Video Fix
- Video requests correctly set `call_type: 'video'` in `consultation_requests`
- Patient side polls for `chat_sessions` with `call_type='video'` and routes to `VideoCallScreen`
- Extended polling (15s, 1s interval) for video session creation

### Admin Login Fix
- `adminAuth.ts` — now handles plain-text passwords stored in DB (legacy) with bcrypt fallback

### OPD Appointments — 400 Fix
- Removed broken PostgREST FK join `doctors:doctor_id(...)` that had no FK constraint
- Now fetches doctors separately with `.in('firebase_uid', ids)` and builds a local map

### Cancel → Home
- `MatchingScreen.onCancel` → goes to `home`
- `AvailableDoctorsScreen.onBack` → goes to `home`

### Supabase Edge Functions Deployed
- `deepgram-token` — creates 60s temp Deepgram token for browser WebSocket STT

---

## PART 7 — REQUIRED SQL TO RUN

Run these in Supabase Dashboard → SQL Editor:

### 1. voice_symptom_keywords table
```sql
-- File: supabase/voice_symptom_keywords_migration.sql
-- (already in project — just run it)
```

### 2. voice_assistant_sessions RLS
```sql
CREATE POLICY "Allow all inserts on voice_assistant_sessions"
ON public.voice_assistant_sessions
FOR INSERT WITH CHECK (true);
```

### 3. AI audit logs (if enabling AI feature)
```sql
CREATE TABLE IF NOT EXISTS ai_suggestion_logs (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id  TEXT NOT NULL,
  doctor_id   TEXT NOT NULL,
  prompt_hash TEXT NOT NULL,
  suggestion  TEXT NOT NULL,
  model_used  TEXT DEFAULT 'gpt-4o',
  shown_at    TIMESTAMPTZ DEFAULT NOW(),
  acted_upon  BOOLEAN DEFAULT FALSE
);
ALTER TABLE ai_suggestion_logs ENABLE ROW LEVEL SECURITY;
```

---

## PART 8 — CORS FIX FOR DOCTOR SIDE APP

The doctor side app gets CORS errors when running on `localhost:8082`.

**Fix 1** — In Supabase Dashboard → Project Settings → API → CORS:
Add `http://localhost:8082` to allowed origins.

**Fix 2** — In doctor app's `supabase.ts`, remove any `credentials: 'include'` override:
```typescript
// Wrong:
createClient(url, key, {
  global: { fetch: (url, opts) => fetch(url, { ...opts, credentials: 'include' }) }
})

// Correct:
createClient(url, key)
```

**Fix 3** — In doctor app's `notifications.ts` line 41, guard vibrate:
```typescript
if (navigator.vibrate) navigator.vibrate(200);
```

---

*Patient App + Doctor App Integration Guide | Instant Doctor Connect | July 2025*
