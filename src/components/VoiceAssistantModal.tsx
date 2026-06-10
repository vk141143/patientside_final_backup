import { useState, useRef, useEffect, useCallback } from 'react';
import { X, Mic, Square, Loader2, CheckCircle, Stethoscope, Wallet, AlertCircle } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { getCurrentUser } from '@/services/auth';
import { WalletRechargeModal } from '@/components/WalletRechargeModal';

export type VAConsultMode = 'instant' | 'available';

interface VoiceAssistantModalProps {
  onClose: () => void;
  walletBalance: number;
  onRecharge: (amount: number) => void;
  onVoiceSubmit: (symptoms: string[], description: string, sinceWhen: string, mode: VAConsultMode, requestId: string) => void;
}

type Step = 'permission' | 'greeting' | 'listening' | 'analyzing' | 'since_when' | 'suggestion' | 'wallet_check';

// ── TTS ───────────────────────────────────────────────────────────────────────
function getVoice() {
  const v = window.speechSynthesis.getVoices();
  return (
    v.find(x => /en[-_]IN/i.test(x.lang) && /female|woman|heera|raveena|zira/i.test(x.name)) ??
    v.find(x => x.lang.startsWith('en') && /female|woman|samantha|karen|victoria|moira|tessa|fiona/i.test(x.name)) ??
    v.find(x => x.lang.startsWith('en')) ?? v[0]
  );
}

function tts(text: string, onDone?: () => void) {
  if (!window.speechSynthesis) { onDone?.(); return; }
  window.speechSynthesis.cancel();

  // Small delay after cancel so browser clears the queue properly
  setTimeout(() => {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-IN'; u.rate = 0.92; u.pitch = 1.05; u.volume = 1.0;
    u.onend = () => onDone?.(); u.onerror = () => onDone?.();
    const go = () => { const v = getVoice(); if (v) u.voice = v; window.speechSynthesis.speak(u); };
    window.speechSynthesis.getVoices().length ? go()
      : (window.speechSynthesis.onvoiceschanged = () => { window.speechSynthesis.onvoiceschanged = null; go(); });
  }, 120);
}

// Speak then call onDone — used before auto-starting mic
function ttsSync(text: string, onDone: () => void) {
  tts(text, onDone);
}

function parseSince(t: string) {
  const s = t.toLowerCase();
  if (/\btoday\b|this morning|just now/.test(s)) return 'Today';
  if (/\byesterday\b/.test(s)) return 'Yesterday';
  if (/2|3|two|three|couple|few days/.test(s)) return '2–3 Days';
  if (/\bweek\b/.test(s)) return '1 Week';
  if (/2.{0,6}week|month/.test(s)) return '2+ Weeks';
  return 'Today';
}

function parseMode(t: string): VAConsultMode | null {
  const s = t.toLowerCase();
  if (/\bnow\b|instant|right now|immediately|quick|urgent|talk now/.test(s)) return 'instant';
  if (/\bbrowse\b|available|find|list|choose|see|search/.test(s)) return 'available';
  return null;
}

// ── Component ─────────────────────────────────────────────────────────────────
export function VoiceAssistantModal({ onClose, walletBalance, onRecharge, onVoiceSubmit }: VoiceAssistantModalProps) {
  const [step, setStep] = useState<Step>('permission');
  const [isListening, setIsListening] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [interim, setInterim] = useState('');
  const [volume, setVolume] = useState(0);
  const [error, setError] = useState('');
  const [symptoms, setSymptoms] = useState<string[]>([]);
  const [specialty, setSpecialty] = useState('General Physician');
  const [sinceWhen, setSinceWhen] = useState('Today');
  const [pendingMode, setPendingMode] = useState<VAConsultMode>('instant');
  const [iPrice, setIPrice] = useState(99);
  const [aPrice, setAPrice] = useState(299);
  const [showWallet, setShowWallet] = useState(false);

  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number>(0);
  const fullRef = useRef('');
  const greetedRef = useRef(false);
  const recogRef = useRef<any>(null);
  const isActiveRef = useRef(false); // true while we want mic running
  const silenceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onFinalRef = useRef<((t: string) => void) | null>(null);

  // ── Volume visualizer ─────────────────────────────────────────────────────────
  const startVol = (stream: MediaStream) => {
    const ctx = new AudioContext();
    const an = ctx.createAnalyser(); an.fftSize = 256;
    ctx.createMediaStreamSource(stream).connect(an);
    audioCtxRef.current = ctx;
    const tick = () => {
      const b = new Uint8Array(an.frequencyBinCount);
      an.getByteFrequencyData(b);
      setVolume(Math.min(100, b.reduce((a, c) => a + c, 0) / b.length * 2.5));
      rafRef.current = requestAnimationFrame(tick);
    };
    tick();
  };

  const stopVol = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    audioCtxRef.current?.close().catch(() => {});
    audioCtxRef.current = null; setVolume(0);
  }, []);

  // ── Stop recognition ──────────────────────────────────────────────────────────
  const stopRec = useCallback(() => {
    isActiveRef.current = false;
    if (silenceTimerRef.current) clearTimeout(silenceTimerRef.current);
    try { recogRef.current?.stop(); } catch { /* */ }
    recogRef.current = null;
    streamRef.current?.getTracks().forEach(t => t.stop());
    streamRef.current = null;
    stopVol();
    setIsListening(false);
  }, [stopVol]);

  // ── Start Web Speech API recognition ─────────────────────────────────────────
  // manualStop=true  → user taps stop button (symptoms step)
  // manualStop=false → auto silence detection (since_when, suggestion steps)
  const startRec = useCallback(async (
    onFinal: (t: string) => void,
    manualStop: boolean,
    silenceMs = 2000
  ) => {
    setTranscript(''); setInterim(''); setError('');
    fullRef.current = '';
    onFinalRef.current = onFinal;
    isActiveRef.current = true;

    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) { setError('Voice recognition not supported on this browser.'); return; }

    // Get mic stream for volume visualizer
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      startVol(stream);
    } catch { /* volume viz optional */ }

    const rec = new SR();
    rec.lang = 'en-IN';
    rec.continuous = true;
    rec.interimResults = true;
    recogRef.current = rec;

    rec.onstart = () => setIsListening(true);

    rec.onresult = (e: any) => {
      let fin = '', intr = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript;
        if (e.results[i].isFinal) fin += t + ' ';
        else intr += t;
      }
      if (fin.trim()) {
        fullRef.current += (fullRef.current ? ' ' : '') + fin.trim();
        setTranscript(fullRef.current);
        setInterim('');

        if (!manualStop) {
          // Auto mode: reset silence timer on each final result
          if (silenceTimerRef.current) clearTimeout(silenceTimerRef.current);
          silenceTimerRef.current = setTimeout(() => {
            stopRec();
            if (fullRef.current.trim()) onFinalRef.current?.(fullRef.current.trim());
          }, silenceMs);
        }
      } else {
        setInterim(intr);
        if (!manualStop && intr.trim()) {
          // Reset silence timer when interim text appears too
          if (silenceTimerRef.current) clearTimeout(silenceTimerRef.current);
          silenceTimerRef.current = setTimeout(() => {
            stopRec();
            if (fullRef.current.trim()) onFinalRef.current?.(fullRef.current.trim());
            else if (intr.trim()) onFinalRef.current?.(intr.trim());
          }, silenceMs);
        }
      }
    };

    rec.onerror = (e: any) => {
      if (e.error === 'no-speech') {
        if (!manualStop) {
          stopRec();
          if (fullRef.current.trim()) {
            onFinalRef.current?.(fullRef.current.trim());
          } else {
            // Nothing heard — ask again
            tts("I couldn't hear you. Please say that again.", () => {
              startRec(onFinal, manualStop, silenceMs);
            });
          }
        }
        return;
      }
      setError('Voice error: ' + e.error + '. Please try again.');
      stopRec();
    };

    rec.onend = () => {
      setIsListening(false);
      // Auto-restart only if still active (mobile cuts recognition mid-sentence)
      if (isActiveRef.current && recogRef.current === rec) {
        try { rec.start(); setIsListening(true); } catch { /* stopped */ }
      }
    };

    try { rec.start(); }
    catch { setError('Could not start microphone. Please try again.'); }
  }, [startVol, stopRec]);

  // ── Manual stop (symptoms only) ───────────────────────────────────────────────
  const handleManualStop = useCallback(() => {
    stopRec();
    const captured = fullRef.current.trim();
    if (captured) onFinalRef.current?.(captured);
    else setError('Nothing heard. Please try again.');
  }, [stopRec]);

  // ── Permission ────────────────────────────────────────────────────────────────
  const requestPermission = async () => {
    setError('');
    try {
      const ctx = new AudioContext(); await ctx.resume(); ctx.close();
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      s.getTracks().forEach(t => t.stop());
      setStep('greeting');
    } catch { setError('Microphone permission denied. Please allow and try again.'); }
  };

  // ── Greeting → listen for symptoms (manual stop) ──────────────────────────────
  useEffect(() => {
    if (step !== 'greeting' || greetedRef.current) return;
    greetedRef.current = true;
    ttsSync(
      "Hello! I'm your health assistant. Please tell me your symptoms.",
      () => { setStep('listening'); startRec(handleSymptomFinal, true); }
    );
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  // ── Symptom analysis ──────────────────────────────────────────────────────────
  const handleSymptomFinal = async (text: string) => {
    setStep('analyzing');
    window.speechSynthesis.cancel();

    const [rulesRes, pricesRes] = await Promise.all([
      supabase.from('voice_symptom_keywords').select('specialty,keywords,priority').eq('active', true).order('priority', { ascending: true }),
      supabase.from('admin_pricing').select('key,value').in('key', ['instant_chat_price', 'available_chat_price']),
    ]);

    const ip = Number(pricesRes.data?.find(r => r.key === 'instant_chat_price')?.value) || 99;
    const ap = Number(pricesRes.data?.find(r => r.key === 'available_chat_price')?.value) || 299;
    setIPrice(ip); setAPrice(ap);

    let matched = 'General Physician';
    const found: string[] = [];
    const t = text.toLowerCase();

    for (const rule of (rulesRes.data ?? [])) {
      const hits = (rule.keywords as string[]).filter(k => t.includes(k.toLowerCase()));
      if (hits.length) { matched = rule.specialty; found.push(...hits); break; }
    }
    if (!found.length) {
      ['fever','cough','cold','headache','weakness','fatigue','body pain','stomach pain',
       'diarrhea','vomiting','nausea','chills','sore throat','dizziness','dehydration',
       'runny nose','sneezing','loose motion','throat pain','body ache','temperature']
        .forEach(k => { if (t.includes(k)) found.push(k); });
    }

    const syms = found.length ? found : [text.split(' ').slice(0, 4).join(' ')];
    setSymptoms(syms); setSpecialty(matched);

    const user = getCurrentUser();
    supabase.from('voice_assistant_sessions').insert({
      user_id: user?.uid ?? null, language: 'en', transcript: text,
      detected_symptoms: syms, doctor_type: matched,
      confidence: found.length >= 2 ? 'High' : 'Medium',
    }).then(() => {});

    // ── Ask since when — AUTO (silence detection, no tap needed) ──────────────
    setStep('since_when');
    ttsSync(
      `I see you have ${syms.slice(0, 2).join(' and ')}. Since when are you feeling this way?`,
      () => startRec((t2) => {
        const sw = parseSince(t2) || 'Today';
        setSinceWhen(sw);
        goSuggestion(sw, matched, syms, ip, ap);
      }, false, 2000)
    );
  };

  // ── Suggestion — AUTO (silence detection) ────────────────────────────────────
  const goSuggestion = (sw: string, spec: string, syms: string[], ip: number, ap: number) => {
    setSinceWhen(sw); setStep('suggestion');
    ttsSync(
      `Based on your symptoms I recommend a ${spec}. Instant consult costs ${ip} rupees, browse doctors costs ${ap} rupees. Say "talk now" for instant or "browse doctors" to choose.`,
      () => startRec((t3) => {
        const mode = parseMode(t3) ?? 'instant';
        checkWallet(mode, sw, spec, syms, ip, ap);
      }, false, 2500)
    );
  };

  // ── Insert consultation_request into DB, then route ──────────────────────────
  const checkWallet = async (mode: VAConsultMode, sw: string, spec: string, syms: string[], ip: number, ap: number) => {
    const req = mode === 'instant' ? ip : ap;
    stopRec(); window.speechSynthesis.cancel(); setPendingMode(mode);
    if (walletBalance < req) {
      const short = req - walletBalance;
      setStep('wallet_check');
      tts(`Your wallet has ${walletBalance} rupees but you need ${req}. Please recharge ${short} rupees to continue.`);
      return;
    }

    // ── INSERT into consultation_requests so doctor side sees it ──
    const user = getCurrentUser();
    if (!user) return;

    const { data: userRow } = await supabase.from('users').select('name').eq('id', user.uid).maybeSingle();
    const patientName = userRow?.name || user.displayName || user.email || 'Patient';
    const description = `Symptoms: ${syms.join(', ')}. Since: ${sw}. Detected via voice assistant.`;

    // Cancel any stale searching requests first
    await supabase.from('consultation_requests')
      .update({ status: 'cancelled' })
      .eq('patient_id', user.uid)
      .eq('status', 'searching');

    const { data: reqRow, error: insertErr } = await supabase
      .from('consultation_requests')
      .insert({
        patient_id: user.uid,
        patient_name: patientName,
        specialty: spec,
        description,
        duration: sw,
        severity: null,
        report_url: null,
        status: 'searching',
        call_type: 'chat',
        consult_mode: mode,
        fee: req,
      })
      .select('id')
      .single();

    if (insertErr || !reqRow?.id) {
      tts('Something went wrong. Please try again.');
      setError('Could not create consultation request. Please try again.');
      return;
    }

    onVoiceSubmit(syms, description, sw, mode, reqRow.id);
  };

  const handleRecharge = async (amount: number) => {
    await onRecharge(amount);
    setShowWallet(false);
    const req = pendingMode === 'instant' ? iPrice : aPrice;
    if (walletBalance + amount >= req) {
      // Re-trigger the insert + route now that balance is sufficient
      checkWallet(pendingMode, sinceWhen, specialty, symptoms, iPrice, aPrice);
    } else {
      tts(`Still need ${req - walletBalance - amount} more rupees. Please recharge again.`);
    }
  };

  useEffect(() => () => { stopRec(); window.speechSynthesis?.cancel(); }, [stopRec]);

  // ── Mic ring visualizer ───────────────────────────────────────────────────────
  const r1 = 80 + volume * 0.5, r2 = 80 + volume * 0.3, glow = 0.08 + volume / 250;

  const MicRing = ({ showStop }: { showStop: boolean }) => (
    <div className="flex flex-col items-center gap-2">
      <div className="relative flex items-center justify-center" style={{ width: 140, height: 140 }}>
        {isListening && <>
          <div className="absolute rounded-full bg-primary transition-all duration-100" style={{ width: r1, height: r1, opacity: glow * 0.4 }} />
          <div className="absolute rounded-full bg-primary transition-all duration-100" style={{ width: r2, height: r2, opacity: glow * 0.65 }} />
        </>}
        <button
          onClick={showStop && isListening ? handleManualStop : undefined}
          className="relative w-20 h-20 rounded-full bg-primary flex items-center justify-center shadow-xl z-10 active:scale-95 transition-transform"
        >
          {showStop && isListening
            ? <Square className="w-7 h-7 text-primary-foreground" fill="white" />
            : <Mic className="w-8 h-8 text-primary-foreground" />}
        </button>
      </div>
      {isListening && (
        <div className="flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
          <span className="text-xs text-muted-foreground">
            {showStop ? 'Listening · tap ■ when done' : 'Listening…'}
          </span>
        </div>
      )}
    </div>
  );

  const req = pendingMode === 'instant' ? iPrice : aPrice;
  const shortfall = Math.max(0, req - walletBalance);

  return (
    <>
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
        <div className="w-full max-w-sm bg-background rounded-3xl shadow-2xl overflow-hidden">

          {/* Header */}
          <div className="flex items-center justify-between px-5 pt-5 pb-3">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-full bg-primary/10 flex items-center justify-center">
                <Stethoscope className="w-4 h-4 text-primary" />
              </div>
              <span className="font-bold text-foreground text-base">Health Assistant</span>
            </div>
            <button onClick={() => { stopRec(); window.speechSynthesis.cancel(); onClose(); }}
              className="w-8 h-8 flex items-center justify-center rounded-full hover:bg-secondary transition-colors">
              <X className="w-4 h-4 text-muted-foreground" />
            </button>
          </div>

          <div className="px-5 pb-7 space-y-5">

            {/* PERMISSION */}
            {step === 'permission' && (
              <div className="text-center space-y-4 py-4">
                <div className="w-20 h-20 rounded-full bg-primary/10 flex items-center justify-center mx-auto">
                  <Mic className="w-9 h-9 text-primary" />
                </div>
                <div>
                  <p className="font-semibold text-foreground">Allow microphone access</p>
                  <p className="text-xs text-muted-foreground mt-1">Processed securely to find the right doctor.</p>
                </div>
                {error && <div className="bg-destructive/10 border border-destructive/20 rounded-xl px-4 py-3"><p className="text-xs text-destructive">{error}</p></div>}
                <button onClick={requestPermission} className="w-full py-3.5 rounded-2xl bg-primary text-primary-foreground font-semibold text-sm">
                  Allow Microphone
                </button>
              </div>
            )}

            {/* GREETING */}
            {step === 'greeting' && (
              <div className="flex flex-col items-center gap-3 py-6">
                <div className="w-16 h-16 rounded-full bg-primary/10 flex items-center justify-center">
                  <Stethoscope className="w-8 h-8 text-primary animate-pulse" />
                </div>
                <p className="text-sm text-muted-foreground">Starting…</p>
              </div>
            )}

            {/* LISTENING — manual stop */}
            {step === 'listening' && (
              <div className="flex flex-col items-center gap-4 py-1">
                <MicRing showStop={true} />
                <div className="text-center">
                  <p className="text-sm font-semibold text-foreground">{isListening ? 'Listening…' : 'Starting…'}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">Tell me your symptoms, then tap ■</p>
                </div>
                {(transcript || interim) && (
                  <div className="w-full bg-muted rounded-2xl px-4 py-3">
                    <p className="text-sm text-foreground leading-relaxed">
                      {transcript}{interim && <span className="text-muted-foreground"> {interim}</span>}
                    </p>
                  </div>
                )}
                {error && <p className="text-xs text-destructive text-center">{error}</p>}
              </div>
            )}

            {/* ANALYZING */}
            {step === 'analyzing' && (
              <div className="flex flex-col items-center gap-3 py-8">
                <Loader2 className="w-9 h-9 text-primary animate-spin" />
                <p className="text-sm font-medium text-foreground">Analyzing your symptoms…</p>
                {transcript && <div className="w-full bg-muted rounded-2xl px-4 py-3"><p className="text-xs text-muted-foreground italic">"{transcript}"</p></div>}
              </div>
            )}

            {/* SINCE WHEN — auto */}
            {step === 'since_when' && (
              <div className="flex flex-col items-center gap-4 py-1">
                <div className="w-full bg-primary/5 border border-primary/20 rounded-2xl px-4 py-3">
                  <p className="text-xs text-muted-foreground mb-1">Detected symptoms</p>
                  <p className="text-sm font-semibold text-primary">{symptoms.slice(0, 4).join(' · ')}</p>
                </div>
                <MicRing showStop={false} />
                <div className="text-center">
                  <p className="text-sm font-semibold text-foreground">{isListening ? 'Listening…' : 'Getting ready…'}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">Just say when — e.g. "today", "yesterday", "2 days"</p>
                </div>
                {(transcript || interim) && (
                  <div className="w-full bg-muted rounded-2xl px-4 py-3">
                    <p className="text-sm text-foreground">{transcript}{interim && <span className="text-muted-foreground"> {interim}</span>}</p>
                  </div>
                )}
              </div>
            )}

            {/* SUGGESTION — auto */}
            {step === 'suggestion' && (
              <div className="space-y-4">
                <div className="flex items-center gap-2 text-emerald-600">
                  <CheckCircle className="w-5 h-5" />
                  <span className="text-sm font-semibold">Recommendation ready</span>
                </div>
                <div className="bg-muted rounded-2xl p-4 space-y-2">
                  <div className="flex justify-between text-xs">
                    <span className="text-muted-foreground">Symptoms</span>
                    <span className="text-foreground font-medium text-right max-w-[180px]">{symptoms.slice(0, 4).join(', ')}</span>
                  </div>
                  <div className="flex justify-between text-xs">
                    <span className="text-muted-foreground">Since</span>
                    <span className="text-foreground font-medium">{sinceWhen}</span>
                  </div>
                  <div className="flex justify-between text-xs">
                    <span className="text-muted-foreground">Recommended</span>
                    <span className="text-primary font-bold">{specialty}</span>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="bg-primary/5 border border-primary/20 rounded-xl px-3 py-2 text-center">
                    <p className="text-[10px] text-muted-foreground">Instant consult</p>
                    <p className="text-base font-bold text-primary">₹{iPrice}</p>
                  </div>
                  <div className="bg-muted border border-border rounded-xl px-3 py-2 text-center">
                    <p className="text-[10px] text-muted-foreground">Browse doctors</p>
                    <p className="text-base font-bold text-foreground">₹{aPrice}</p>
                  </div>
                </div>
                <MicRing showStop={false} />
                <div className="text-center">
                  <p className="text-xs text-muted-foreground">
                    Say <span className="font-semibold text-primary">"talk now"</span> or <span className="font-semibold text-primary">"browse doctors"</span>
                  </p>
                </div>
                {(transcript || interim) && (
                  <div className="w-full bg-muted rounded-2xl px-4 py-2">
                    <p className="text-sm text-center text-foreground">{transcript}{interim && <span className="text-muted-foreground"> {interim}</span>}</p>
                  </div>
                )}
                {/* tap fallback */}
                <div className="grid grid-cols-2 gap-3">
                  <button onClick={() => checkWallet('instant', sinceWhen, specialty, symptoms, iPrice, aPrice)}
                    className="flex flex-col items-center gap-1 p-3.5 rounded-2xl bg-primary text-primary-foreground font-semibold text-sm shadow-md active:scale-95 transition-transform">
                    <span className="text-lg">⚡</span>Talk Now
                    <span className="text-[11px] font-normal opacity-80">₹{iPrice}</span>
                  </button>
                  <button onClick={() => checkWallet('available', sinceWhen, specialty, symptoms, iPrice, aPrice)}
                    className="flex flex-col items-center gap-1 p-3.5 rounded-2xl border-2 border-border bg-card text-foreground font-semibold text-sm hover:border-primary hover:bg-primary/5 active:scale-95 transition-all">
                    <span className="text-lg">🔍</span>Browse
                    <span className="text-[11px] font-normal text-muted-foreground">₹{aPrice}</span>
                  </button>
                </div>
              </div>
            )}

            {/* WALLET CHECK */}
            {step === 'wallet_check' && (
              <div className="space-y-4 py-2">
                <div className="flex items-center gap-2 text-destructive">
                  <AlertCircle className="w-5 h-5" />
                  <span className="text-sm font-semibold">Insufficient Balance</span>
                </div>
                <div className="bg-destructive/5 border border-destructive/20 rounded-2xl p-4 space-y-2.5">
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">Required</span>
                    <span className="font-bold">₹{req}</span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">Your wallet</span>
                    <span className="font-bold">₹{walletBalance}</span>
                  </div>
                  <div className="h-px bg-destructive/20" />
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground font-medium">Recharge needed</span>
                    <span className="font-bold text-destructive">₹{shortfall}</span>
                  </div>
                </div>
                <p className="text-xs text-muted-foreground text-center">
                  Recharge at least ₹{shortfall} to proceed with {pendingMode === 'instant' ? 'instant consult' : 'browsing doctors'}.
                </p>
                <div className="grid grid-cols-2 gap-3">
                  <button onClick={() => setShowWallet(true)}
                    className="flex items-center justify-center gap-2 py-3 rounded-2xl bg-primary text-primary-foreground font-semibold text-sm">
                    <Wallet className="w-4 h-4" /> Recharge
                  </button>
                  <button onClick={() => setStep('suggestion')}
                    className="py-3 rounded-2xl border border-border text-sm font-medium text-foreground hover:bg-secondary transition-colors">
                    Go Back
                  </button>
                </div>
              </div>
            )}

          </div>
        </div>
      </div>

      {showWallet && (
        <WalletRechargeModal currentBalance={walletBalance} onRecharge={handleRecharge} onClose={() => setShowWallet(false)} />
      )}
    </>
  );
}
