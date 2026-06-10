-- voice_symptom_keywords: admin-managed keyword rules for voice assistant routing
create table if not exists public.voice_symptom_keywords (
  id          uuid primary key default gen_random_uuid(),
  specialty   text not null,
  keywords    text[] not null default '{}',
  active      boolean not null default true,
  priority    integer not null default 10,
  created_at  timestamptz default now()
);

-- RLS: admin writes, all authenticated users can read
alter table public.voice_symptom_keywords enable row level security;

create policy "Anyone can read active keywords"
  on public.voice_symptom_keywords for select
  using (true);

create policy "Service role can manage keywords"
  on public.voice_symptom_keywords for all
  using (true);

-- Seed default General Physician rule
```sql
insert into public.voice_symptom_keywords (
  specialty,
  keywords,
  active,
  priority
)
values (
  'General Physician',
  array[
    -- Fever & Infection
    'fever',
    'high fever',
    'low fever',
    'temperature',
    'high temperature',
    'chills',
    'shivering',
    'night sweats',
    'viral fever',
    'infection',
    'flu',
    'viral',
    'viral infection',
    'feeling feverish',

    -- Cold & Respiratory
    'cold',
    'cough',
    'dry cough',
    'wet cough',
    'persistent cough',
    'runny nose',
    'blocked nose',
    'stuffy nose',
    'nasal congestion',
    'sneezing',
    'breathing problem',
    'mild breathing difficulty',
    'shortness of breath',
    'chest congestion',
    'phlegm',
    'mucus',
    'wheezing',
    'cold symptoms',

    -- Throat & Mouth
    'sore throat',
    'throat pain',
    'throat irritation',
    'difficulty swallowing',
    'pain while swallowing',
    'mouth ulcer',
    'mouth sores',
    'bad breath',
    'dry mouth',
    'hoarse voice',
    'voice change',

    -- Head & Neurological
    'headache',
    'migraine',
    'head pain',
    'heavy head',
    'dizziness',
    'lightheadedness',
    'vertigo',
    'faint feeling',
    'weakness',
    'fatigue',
    'tiredness',
    'sleepiness',
    'drowsiness',
    'low energy',
    'lack of concentration',
    'brain fog',

    -- Body & Muscles
    'body pain',
    'body ache',
    'muscle pain',
    'muscle ache',
    'joint pain',
    'back pain',
    'neck pain',
    'shoulder pain',
    'leg pain',
    'arm pain',
    'knee pain',
    'general pain',
    'body stiffness',

    -- Digestive System
    'stomach pain',
    'abdominal pain',
    'belly pain',
    'gas',
    'acidity',
    'heartburn',
    'indigestion',
    'bloating',
    'stomach discomfort',
    'diarrhea',
    'loose motion',
    'loose motions',
    'loose stools',
    'constipation',
    'vomiting',
    'nausea',
    'loss of appetite',
    'poor appetite',
    'food poisoning',
    'upset stomach',
    'burping',
    'acid reflux',

    -- Hydration
    'dehydration',
    'dry throat',
    'excessive thirst',
    'not drinking enough water',

    -- General Illness
    'not feeling well',
    'feeling sick',
    'feeling weak',
    'unwell',
    'sick',
    'illness',
    'health issue',
    'general discomfort',
    'malaise',

    -- Minor Skin Issues
    'skin rash',
    'itching',
    'itchy skin',
    'red spots',
    'allergy',
    'allergic reaction',
    'skin irritation',
    'minor swelling',
    'hives',

    -- Eye Symptoms
    'red eyes',
    'itchy eyes',
    'watery eyes',
    'eye irritation',
    'eye redness',
    'burning eyes',

    -- Ear Symptoms
    'ear pain',
    'ear ache',
    'blocked ear',
    'ear discomfort',
    'ringing in ears',

    -- Urinary Symptoms
    'burning urination',
    'pain while urinating',
    'frequent urination',
    'urinary infection',
    'uti symptoms',
    'urine problem',

    -- Blood Pressure
    'high blood pressure',
    'low blood pressure',
    'bp issue',
    'blood pressure problem',

    -- Blood Sugar
    'high sugar',
    'low sugar',
    'blood sugar issue',
    'diabetes symptoms',

    -- Sleep Related
    'insomnia',
    'sleep problem',
    'unable to sleep',
    'poor sleep',
    'disturbed sleep',

    -- Allergies
    'allergy symptoms',
    'seasonal allergy',
    'dust allergy',
    'pollen allergy',

    -- Women's General Health
    'period pain',
    'menstrual cramps',
    'irregular periods',
    'heavy periods',

    -- Common Child Symptoms
    'child fever',
    'child cough',
    'child cold',
    'baby fever',
    'baby cough'
  ],
  true,
  1
);
```
on conflict do nothing;
