import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { Plus, Trash2, Save, ToggleLeft, ToggleRight, ChevronDown, ChevronUp } from 'lucide-react';

const SPECIALTIES = [
  'General Physician', 'Dermatologist', 'Pediatrician', 'ENT Specialist',
  'Cardiologist', 'Orthopedic', 'Gynecologist', 'Neurologist',
  'Gastroenterologist', 'Pulmonologist', 'Psychiatrist', 'Ophthalmologist',
  'Urologist', 'Endocrinologist', 'Oncologist',
];

interface KeywordRule {
  id?: string;
  specialty: string;
  keywords: string[];
  active: boolean;
  priority: number;
}

interface RowEditorProps {
  rule: KeywordRule;
  onChange: (r: KeywordRule) => void;
  onSave: () => void;
  onDelete: () => void;
  saving: boolean;
}

function RowEditor({ rule, onChange, onSave, onDelete, saving }: RowEditorProps) {
  const [open, setOpen] = useState(!rule.id); // new rows start expanded
  const [kwInput, setKwInput] = useState('');

  const addKeyword = () => {
    const kw = kwInput.trim().toLowerCase();
    if (!kw || rule.keywords.includes(kw)) return;
    onChange({ ...rule, keywords: [...rule.keywords, kw] });
    setKwInput('');
  };

  const removeKeyword = (kw: string) =>
    onChange({ ...rule, keywords: rule.keywords.filter(k => k !== kw) });

  return (
    <div className={`border rounded-2xl overflow-hidden transition-all ${rule.active ? 'border-teal-500/30 bg-gray-800' : 'border-gray-700 bg-gray-850'}`}>
      {/* Row header */}
      <div className="flex items-center gap-3 px-4 py-3 cursor-pointer" onClick={() => setOpen(o => !o)}>
        <button onClick={(e) => { e.stopPropagation(); onChange({ ...rule, active: !rule.active }); }}
          className="flex-shrink-0">
          {rule.active
            ? <ToggleRight className="w-6 h-6 text-teal-400" />
            : <ToggleLeft className="w-6 h-6 text-gray-500" />}
        </button>
        <select value={rule.specialty}
          onClick={e => e.stopPropagation()}
          onChange={e => onChange({ ...rule, specialty: e.target.value })}
          className="flex-1 bg-transparent text-sm font-semibold text-white outline-none cursor-pointer">
          {SPECIALTIES.map(s => <option key={s} value={s} className="bg-gray-900">{s}</option>)}
        </select>
        <span className="text-xs text-gray-500">{rule.keywords.length} keywords</span>
        <span className="text-xs text-gray-500 bg-gray-700 px-2 py-0.5 rounded-full">P{rule.priority}</span>
        {open ? <ChevronUp className="w-4 h-4 text-gray-400" /> : <ChevronDown className="w-4 h-4 text-gray-400" />}
      </div>

      {open && (
        <div className="px-4 pb-4 space-y-3 border-t border-gray-700 pt-3">
          {/* Priority */}
          <div className="flex items-center gap-3">
            <label className="text-xs text-gray-400 w-16 flex-shrink-0">Priority</label>
            <input type="number" min={1} max={99} value={rule.priority}
              onChange={e => onChange({ ...rule, priority: Number(e.target.value) })}
              className="w-20 h-8 px-3 rounded-lg bg-gray-700 border border-gray-600 text-sm text-white outline-none focus:border-teal-500" />
            <span className="text-xs text-gray-500">Lower = matched first</span>
          </div>

          {/* Keywords */}
          <div>
            <label className="text-xs text-gray-400 block mb-2">Keywords (comma or Enter to add)</label>
            <div className="flex flex-wrap gap-1.5 mb-2 min-h-[28px]">
              {rule.keywords.map(kw => (
                <span key={kw} className="flex items-center gap-1 px-2.5 py-1 rounded-full bg-teal-500/10 border border-teal-500/30 text-xs text-teal-300">
                  {kw}
                  <button onClick={() => removeKeyword(kw)} className="ml-0.5 hover:text-red-400">×</button>
                </span>
              ))}
            </div>
            <div className="flex gap-2">
              <input value={kwInput}
                onChange={e => setKwInput(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addKeyword(); } }}
                placeholder="e.g. chest pain, shortness of breath"
                className="flex-1 h-9 px-3 rounded-xl bg-gray-700 border border-gray-600 text-sm text-white placeholder:text-gray-500 outline-none focus:border-teal-500" />
              <button onClick={addKeyword}
                className="h-9 px-3 rounded-xl bg-teal-500/20 border border-teal-500/30 text-teal-400 hover:bg-teal-500/30 transition-colors">
                <Plus className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Actions */}
          <div className="flex gap-2 pt-1">
            <button onClick={onSave} disabled={saving}
              className="flex items-center gap-2 h-9 px-4 rounded-xl bg-teal-500 text-white text-sm font-medium hover:bg-teal-400 disabled:opacity-50 transition-colors">
              <Save className="w-4 h-4" />
              {saving ? 'Saving…' : 'Save'}
            </button>
            <button onClick={onDelete}
              className="h-9 px-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-400 hover:bg-red-500/20 transition-colors">
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function VoiceSymptomKeywordsPage() {
  const [rules, setRules] = useState<KeywordRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState<string | null>(null);

  const fetchRules = async () => {
    const { data } = await supabase
      .from('voice_symptom_keywords')
      .select('*')
      .order('priority', { ascending: true });
    setRules((data ?? []).map(r => ({ ...r, keywords: r.keywords ?? [] })));
    setLoading(false);
  };

  useEffect(() => { fetchRules(); }, []);

  const addNew = () => {
    setRules(prev => [...prev, {
      specialty: 'General Physician',
      keywords: [],
      active: true,
      priority: (rules.length + 1),
    }]);
  };

  const handleChange = (index: number, updated: KeywordRule) => {
    setRules(prev => prev.map((r, i) => i === index ? updated : r));
  };

  const handleSave = async (index: number) => {
    const rule = rules[index];
    setSavingId(rule.id ?? `new-${index}`);
    if (rule.id) {
      await supabase.from('voice_symptom_keywords').update({
        specialty: rule.specialty,
        keywords: rule.keywords,
        active: rule.active,
        priority: rule.priority,
      }).eq('id', rule.id);
    } else {
      const { data } = await supabase.from('voice_symptom_keywords').insert({
        specialty: rule.specialty,
        keywords: rule.keywords,
        active: rule.active,
        priority: rule.priority,
      }).select('id').single();
      if (data?.id) {
        setRules(prev => prev.map((r, i) => i === index ? { ...r, id: data.id } : r));
      }
    }
    setSavingId(null);
  };

  const handleDelete = async (index: number) => {
    const rule = rules[index];
    if (rule.id) {
      if (!confirm(`Delete keywords for ${rule.specialty}?`)) return;
      await supabase.from('voice_symptom_keywords').delete().eq('id', rule.id);
    }
    setRules(prev => prev.filter((_, i) => i !== index));
  };

  if (loading) return (
    <div className="flex items-center justify-center h-64">
      <div className="w-8 h-8 border-2 border-teal-500 border-t-transparent rounded-full animate-spin" />
    </div>
  );

  return (
    <div className="p-6 space-y-4 max-w-3xl">
      {/* Info banner */}
      <div className="bg-teal-500/10 border border-teal-500/20 rounded-2xl p-4">
        <p className="text-sm text-teal-300 font-medium">Voice Assistant — Symptom Keywords</p>
        <p className="text-xs text-gray-400 mt-1">
          Add keyword rules per specialty. When a patient describes symptoms, the assistant checks these keywords in order of priority
          to suggest the right doctor. Lower priority number = matched first.
        </p>
      </div>

      {/* Rules list */}
      <div className="space-y-3">
        {rules.map((rule, i) => (
          <RowEditor
            key={rule.id ?? `new-${i}`}
            rule={rule}
            onChange={(updated) => handleChange(i, updated)}
            onSave={() => handleSave(i)}
            onDelete={() => handleDelete(i)}
            saving={savingId === (rule.id ?? `new-${i}`)}
          />
        ))}
      </div>

      {rules.length === 0 && (
        <div className="text-center py-12 text-gray-500 text-sm">
          No keyword rules yet. Add one to get started.
        </div>
      )}

      {/* Add new */}
      <button onClick={addNew}
        className="flex items-center gap-2 h-11 px-5 rounded-2xl border-2 border-dashed border-gray-700 text-gray-400 hover:border-teal-500 hover:text-teal-400 transition-all text-sm font-medium w-full justify-center">
        <Plus className="w-4 h-4" />
        Add Specialty Rule
      </button>
    </div>
  );
}
