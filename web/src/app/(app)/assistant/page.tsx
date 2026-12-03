'use client'

import { useEffect, useState } from 'react'
import useSWR from 'swr'
import { Sparkles, Brain, Bell, Trash2, Pencil, Check, X, Loader2, RefreshCw } from 'lucide-react'

interface Fact { key: string; text: string; category: string; at: string }
interface AssistantData {
  names: { assistantName: string; userName: string }
  persona: Record<string, string>
  settings: Record<string, string>
  facts: Fact[]
}
interface BotStatus { running: boolean; startedAt: string | null }

const fetcher = (url: string) => fetch(url).then(r => r.json())

const CATEGORIES = ['kişi', 'hedef', 'tercih', 'alışkanlık', 'proje', 'olay', 'diğer']
const LEVELS: Array<{ id: string; title: string; desc: string }> = [
  { id: 'off',    title: 'Kapalı',  desc: 'Sadece sen yazınca ve görev saatlerinde konuşur.' },
  { id: 'low',    title: 'Sakin',   desc: 'Sabah ve akşam birer mesaj. Günde en fazla 2.' },
  { id: 'normal', title: 'Dengeli', desc: 'Sabah, akşam ve 4 saat sessizlikte kısa bir yoklama. Günde en fazla 4.' },
  { id: 'high',   title: 'Yakın',   desc: 'Daha sık yoklar (2 saat sessizlik). Günde en fazla 6.' },
]

const card = { background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)' }
const inputStyle = { background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.08)' }
const inputCls = 'w-full px-4 py-2.5 rounded-xl text-white placeholder-zinc-600 text-sm outline-none focus:ring-2 focus:ring-blue-500/40 transition-all'
const btnCls = 'flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-medium text-white disabled:opacity-50 transition-all'
const btnStyle = { background: 'linear-gradient(135deg, #3b82f6, #8b5cf6)' }

function Section({ icon, title, hint, children }: { icon: React.ReactNode; title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="rounded-2xl p-6 mb-6" style={card}>
      <h2 className="text-white font-semibold text-sm flex items-center gap-2 mb-1">{icon}{title}</h2>
      {hint && <p className="text-zinc-500 text-xs mb-5">{hint}</p>}
      {!hint && <div className="mb-4" />}
      {children}
    </div>
  )
}

function Label({ children }: { children: React.ReactNode }) {
  return <label className="block text-xs text-zinc-400 mb-1.5">{children}</label>
}

export default function AssistantPage() {
  const { data, mutate } = useSWR<AssistantData>('/api/assistant', fetcher)
  const { data: bot, mutate: mutateBot } = useSWR<BotStatus>('/api/bot', fetcher, { refreshInterval: 5000 })

  // Kişilik
  const [assistantName, setAssistantName] = useState('')
  const [userName, setUserName] = useState('')
  const [address, setAddress] = useState<'sen' | 'siz'>('sen')
  const [style, setStyle] = useState('')
  const [about, setAbout] = useState('')
  // Proaktiflik
  const [level, setLevel] = useState('normal')
  const [morning, setMorning] = useState('09:00')
  const [evening, setEvening] = useState('21:30')
  const [quietStart, setQuietStart] = useState('23:30')
  const [quietEnd, setQuietEnd] = useState('08:00')

  const [saving, setSaving] = useState<string>('')
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [loaded, setLoaded] = useState(false)

  // Hafıza
  const [newText, setNewText] = useState('')
  const [newCat, setNewCat] = useState('diğer')
  const [editKey, setEditKey] = useState<string | null>(null)
  const [editText, setEditText] = useState('')
  const [restarting, setRestarting] = useState(false)

  useEffect(() => {
    if (!data || loaded) return
    setAssistantName(data.names.assistantName)
    setUserName(data.names.userName)
    setAddress(data.persona.address === 'siz' ? 'siz' : 'sen')
    setStyle(data.persona.style || '')
    setAbout(data.persona.about || '')
    setLevel(data.settings.proactivity || 'normal')
    setMorning(data.settings.morning_time || '09:00')
    setEvening(data.settings.evening_time || '21:30')
    setQuietStart(data.settings.quiet_start || '23:30')
    setQuietEnd(data.settings.quiet_end || '08:00')
    setLoaded(true)
  }, [data, loaded])

  async function save(section: 'persona' | 'proactive') {
    setSaving(section)
    setMsg(null)
    const body = section === 'persona'
      ? { names: { assistantName, userName }, persona: { address, style, about } }
      : { settings: { proactivity: level, morning_time: morning, evening_time: evening, quiet_start: quietStart, quiet_end: quietEnd } }
    try {
      const res = await fetch('/api/assistant', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const json = await res.json()
      if (res.ok && json.ok) setMsg({ kind: 'ok', text: 'Kaydedildi. Bot en geç 5 dakikada uygular (hemen uygulamak için "Botu yeniden başlat").' })
      else setMsg({ kind: 'err', text: (json.errors && json.errors.join(', ')) || json.error || 'Kaydedilemedi.' })
    } catch {
      setMsg({ kind: 'err', text: 'Bağlantı hatası.' })
    }
    setSaving('')
    mutate()
  }

  async function addFact() {
    if (!newText.trim()) return
    setSaving('fact')
    await fetch('/api/assistant', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: newText, category: newCat }) })
    setNewText('')
    setSaving('')
    mutate()
  }

  async function saveEdit(f: Fact) {
    if (!editText.trim()) return
    await fetch('/api/assistant', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: f.key, text: editText, category: f.category }) })
    setEditKey(null)
    mutate()
  }

  async function removeFact(key: string) {
    await fetch(`/api/assistant?key=${encodeURIComponent(key)}`, { method: 'DELETE' })
    mutate()
  }

  async function removeAll() {
    if (!window.confirm('Asistanın seni tanıdığı TÜM hafıza maddeleri silinecek. Emin misin?')) return
    await fetch('/api/assistant?all=1', { method: 'DELETE' })
    mutate()
  }

  async function restartBot() {
    setRestarting(true)
    try {
      if (bot?.running) {
        await fetch('/api/bot', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'stop' }) })
        await new Promise(r => setTimeout(r, 1200))
      }
      await fetch('/api/bot', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'start' }) })
    } finally {
      setRestarting(false)
      mutateBot()
    }
  }

  if (!data) {
    return <div className="p-8 text-zinc-500 text-sm flex items-center gap-2"><Loader2 size={14} className="animate-spin" /> Yükleniyor…</div>
  }

  return (
    <div className="p-8 max-w-2xl mx-auto">
      <div className="mb-8 flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white mb-1">Asistan</h1>
          <p className="text-zinc-400 text-sm">Kişiliğini, ne kadar sık yazacağını ve seninle ilgili neleri bildiğini buradan yönet.</p>
        </div>
        <button onClick={restartBot} disabled={restarting} className={btnCls} style={{ background: 'rgba(255,255,255,0.08)' }}>
          {restarting ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
          {bot?.running ? 'Botu yeniden başlat' : 'Botu başlat'}
        </button>
      </div>

      {msg && (
        <p className="text-xs mb-4 px-3 py-2 rounded-lg" style={{ background: msg.kind === 'ok' ? 'rgba(34,197,94,0.1)' : 'rgba(239,68,68,0.1)', color: msg.kind === 'ok' ? '#4ade80' : '#f87171' }}>
          {msg.text}
        </p>
      )}

      {/* Kişilik */}
      <Section icon={<Sparkles size={15} className="text-zinc-400" />} title="Kişilik" hint="Asistanın nasıl konuşacağı. Boş bıraktığın alanlar varsayılan arkadaş tonunu kullanır.">
        <div className="grid grid-cols-2 gap-3 mb-3">
          <div><Label>Asistanın adı</Label><input className={inputCls} style={inputStyle} value={assistantName} onChange={e => setAssistantName(e.target.value)} maxLength={40} /></div>
          <div><Label>Sana nasıl seslensin?</Label><input className={inputCls} style={inputStyle} value={userName} onChange={e => setUserName(e.target.value)} maxLength={40} placeholder="Örn: Alp" /></div>
        </div>
        <div className="mb-3">
          <Label>Hitap</Label>
          <div className="flex gap-2">
            {(['sen', 'siz'] as const).map(a => (
              <button key={a} onClick={() => setAddress(a)} className="px-4 py-2 rounded-xl text-sm"
                style={{ background: address === a ? 'rgba(96,165,250,0.18)' : 'rgba(255,255,255,0.05)', border: address === a ? '1px solid rgba(96,165,250,0.5)' : '1px solid rgba(255,255,255,0.08)', color: address === a ? '#93c5fd' : '#a1a1aa' }}>
                {a === 'sen' ? 'Sen (samimi)' : 'Siz (resmî)'}
              </button>
            ))}
          </div>
        </div>
        <div className="mb-3">
          <Label>Üslup (isteğe bağlı)</Label>
          <textarea className={inputCls} style={inputStyle} rows={3} value={style} onChange={e => setStyle(e.target.value)} maxLength={500}
            placeholder="Örn: Kısa yaz, bol espri yap, bazen sert ama dürüst ol. Sabahları enerjik, akşamları sakin." />
        </div>
        <div className="mb-4">
          <Label>Kendin hakkında, asistanın bilmesini istediklerin</Label>
          <textarea className={inputCls} style={inputStyle} rows={5} value={about} onChange={e => setAbout(e.target.value)} maxLength={2000}
            placeholder="Ne iş yaptığın, hedeflerin, nelerden hoşlandığın, seni nasıl motive edeceği…" />
        </div>
        <button onClick={() => save('persona')} disabled={saving === 'persona'} className={btnCls} style={btnStyle}>
          {saving === 'persona' ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />} Kaydet
        </button>
      </Section>

      {/* Proaktiflik */}
      <Section icon={<Bell size={15} className="text-zinc-400" />} title="Ne kadar yazsın?" hint="Görev saatlerinde hatırlatma her zaman gelir. Buradaki ayarlar asistanın kendiliğinden yazdığı mesajlar için.">
        <div className="space-y-2 mb-4">
          {LEVELS.map(l => (
            <button key={l.id} onClick={() => setLevel(l.id)} className="w-full text-left px-4 py-3 rounded-xl"
              style={{ background: level === l.id ? 'rgba(96,165,250,0.12)' : 'rgba(255,255,255,0.04)', border: level === l.id ? '1px solid rgba(96,165,250,0.45)' : '1px solid rgba(255,255,255,0.08)' }}>
              <div className="text-sm text-white font-medium">{l.title}</div>
              <div className="text-xs text-zinc-400">{l.desc}</div>
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-3 mb-3">
          <div><Label>Sabah mesajı</Label><input type="time" className={inputCls} style={inputStyle} value={morning} onChange={e => setMorning(e.target.value)} /></div>
          <div><Label>Akşam mesajı</Label><input type="time" className={inputCls} style={inputStyle} value={evening} onChange={e => setEvening(e.target.value)} /></div>
          <div><Label>Sessiz saat başlangıcı</Label><input type="time" className={inputCls} style={inputStyle} value={quietStart} onChange={e => setQuietStart(e.target.value)} /></div>
          <div><Label>Sessiz saat bitişi</Label><input type="time" className={inputCls} style={inputStyle} value={quietEnd} onChange={e => setQuietEnd(e.target.value)} /></div>
        </div>
        <p className="text-zinc-500 text-xs mb-4">Sessiz saatlerde kendiliğinden mesaj atmaz. Üst üste 3 mesajına cevap vermezsen, sen yazana kadar susar.</p>
        <button onClick={() => save('proactive')} disabled={saving === 'proactive'} className={btnCls} style={btnStyle}>
          {saving === 'proactive' ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />} Kaydet
        </button>
      </Section>

      {/* Hafıza */}
      <Section icon={<Brain size={15} className="text-zinc-400" />} title={`Hafıza (${data.facts.length})`} hint="Asistanın seninle ilgili hatırladıkları. Sohbetten kendisi ekler; buradan düzenleyebilir, silebilir veya kendin ekleyebilirsin.">
        <div className="flex gap-2 mb-4">
          <input className={inputCls} style={inputStyle} value={newText} onChange={e => setNewText(e.target.value)} onKeyDown={e => e.key === 'Enter' && addFact()}
            placeholder="Örn: Ablam Ayşe İzmir'de yaşıyor" maxLength={500} />
          <select value={newCat} onChange={e => setNewCat(e.target.value)} className="px-3 rounded-xl text-sm text-white outline-none" style={inputStyle}>
            {CATEGORIES.map(c => <option key={c} value={c} className="bg-zinc-900">{c}</option>)}
          </select>
          <button onClick={addFact} disabled={saving === 'fact' || !newText.trim()} className={btnCls} style={btnStyle}>Ekle</button>
        </div>

        {data.facts.length === 0 ? (
          <p className="text-zinc-500 text-sm">Henüz bir şey yok. Asistanla konuştukça burası dolacak.</p>
        ) : (
          <ul className="space-y-2">
            {data.facts.map(f => (
              <li key={f.key} className="flex items-start gap-3 px-3 py-2.5 rounded-xl" style={{ background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.06)' }}>
                <span className="text-[10px] uppercase tracking-wide text-zinc-400 px-2 py-0.5 rounded-md mt-0.5 shrink-0" style={{ background: 'rgba(255,255,255,0.07)' }}>{f.category}</span>
                {editKey === f.key ? (
                  <>
                    <input className="flex-1 bg-transparent text-white text-sm outline-none border-b border-blue-500/50" value={editText} onChange={e => setEditText(e.target.value)} onKeyDown={e => e.key === 'Enter' && saveEdit(f)} autoFocus />
                    <button onClick={() => saveEdit(f)} className="text-green-400"><Check size={15} /></button>
                    <button onClick={() => setEditKey(null)} className="text-zinc-500"><X size={15} /></button>
                  </>
                ) : (
                  <>
                    <span className="flex-1 text-sm text-zinc-200">{f.text}</span>
                    <button onClick={() => { setEditKey(f.key); setEditText(f.text) }} className="text-zinc-500 hover:text-zinc-200"><Pencil size={14} /></button>
                    <button onClick={() => removeFact(f.key)} className="text-zinc-500 hover:text-red-400"><Trash2 size={14} /></button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}

        {data.facts.length > 0 && (
          <button onClick={removeAll} className="mt-4 text-xs text-zinc-500 hover:text-red-400">Tüm hafızayı sil</button>
        )}
      </Section>
    </div>
  )
}
