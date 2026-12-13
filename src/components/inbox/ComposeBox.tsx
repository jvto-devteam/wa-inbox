'use client'
import { ImagePreviewButton } from './ImagePreviewButton'
import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent } from 'react'
import { ChevronDown, FileText, Film, Image as ImageIcon, Music, RefreshCw, X } from 'lucide-react'
import { SENDER_LABEL, type MessageView } from './MessageBubble'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { Card } from '@/components/ui/card'
import { formatWhatsAppText } from '@/lib/whatsapp-format'
import { TemplatePreviewBubble, type PreviewButton, type PreviewCard } from './TemplatePreviewBubble'
import { bookingVariableFields, resolveVariableField, type VariableField } from '@/lib/booking/variable-fields'
import { extractVariableNumbers, interpolateVariables } from '@/lib/template-variables'
import type { BookingData } from '@/lib/booking/client'
import { followUpNeedsTemplate, followUpWindowWarning } from '@/lib/inbox/service-window'
import type { ReplyMode } from '@/lib/inbox/reply-mode'

// Maps a variable's 1-indexed position (as a string key, e.g. "1" for {{1}}) to a
// src/lib/booking/variable-fields.ts field key, chosen once at template-creation time --
// applies to OFFICIAL `variables` (positional) and QUICK_REPLY `{{n}}` alike.
type VariableBindings = Record<string, string> | null
type QuickReplyTemplate = { id: string; name: string; category: string | null; body: string; variableBindings?: VariableBindings }
type OfficialTemplate = {
  id: string
  name: string
  body: string
  variables: string[] | null
  variableBindings?: VariableBindings
  metaStatus: string
  format: string
  cards?: PreviewCard[] | null
  offerTitle?: string | null
  buttons?: PreviewButton[] | null
  couponButtonText?: string | null
}
type TemplateApiRow = QuickReplyTemplate &
  Omit<OfficialTemplate, 'id' | 'name' | 'body'> & { type: string }
type MediaKind = 'image' | 'video' | 'audio' | 'document'
type UploadedMedia = { url: string; type: MediaKind; mimeType: string; fileName: string }
// A local, not-yet-uploaded selection -- exists purely so the rich preview (actual thumbnail
// for image/video) can show up the instant a file is picked, without waiting on the upload
// round trip. `previewUrl` is a local blob: URL (see URL.createObjectURL), never sent anywhere.
type PendingFile = { file: File; previewUrl: string; kind: MediaKind }

const UNCATEGORIZED_LABEL = 'Lainnya'
const REPLY_MODE_OPTIONS: ReadonlyArray<[ReplyMode, string]> = [
  ['AUTO', 'Otomatis'],
  ['SUGGEST', 'Suggest'],
  ['MANUAL', 'Manual'],
]
const ATTACHMENT_ICON: Record<MediaKind, typeof ImageIcon> = {
  image: ImageIcon,
  video: Film,
  audio: Music,
  document: FileText,
}
// Placeholder kotak tulis. Bentuk lamanya 'Reply on WhatsApp...' -- satu-satunya kalimat
// berbahasa Inggris di layar yang seluruhnya berbahasa Indonesia, dan ia menyebut aplikasi
// lain, bukan pekerjaan yang sedang dilakukan di sini.
export const COMPOSER_PLACEHOLDER = 'Tulis balasan ke pelanggan...'

function mediaKindFromMime(mime: string): MediaKind {
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('video/')) return 'video'
  if (mime.startsWith('audio/')) return 'audio'
  return 'document'
}

// Two entry points into the same hidden input, distinguished only by which file types the OS
// picker offers -- both ultimately upload through the identical path, since the server
// classifies the real type itself regardless of which menu item the agent clicked.
const ATTACH_ACCEPT: Record<'media' | 'document', string> = {
  media: 'image/*,video/*',
  document: '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,audio/*',
}

// Lets an agent fill a template variable (OFFICIAL {{n}} param or QUICK_REPLY {{n}} in the raw
// body) from the current conversation's contact/booking data instead of typing it by hand --
// e.g. the customer's name, the booked package, the remaining balance. `fields` is computed
// once per conversation (see ThreadView) from whatever the real booking API actually returned,
// so the options offered here are exactly whatever data exists for THIS customer, no more.
function VariableSourceSelect({ fields, onPick }: { fields: VariableField[]; onPick: (value: string) => void }) {
  if (fields.length === 0) return null
  return (
    <select
      aria-label="Isi dari data booking/kontak"
      value=""
      onChange={(e) => {
        if (e.target.value) onPick(e.target.value)
        e.target.value = ''
      }}
      className="field-focus select-chevron h-8 shrink-0 rounded-md border border-line-strong bg-surface pr-6 pl-2 text-xs text-ink-muted outline-none"
    >
      <option value="">Isi dari data...</option>
      {fields.map((f, i) => (
        <option key={i} value={f.value}>
          {f.label}
        </option>
      ))}
    </select>
  )
}

export function ComposeBox({
  conversationId,
  replyingTo,
  contactName = null,
  bookingData = null,
  isTest = false,
  dryRun = false,
  platform = null,
  lastInboundAt = null,
  followUp = false,
  replyMode,
  onReplyModeChange,
  onRegenerateSuggestion,
  suggestionOptions = [],
  suggestionLoading = false,
  suggestionInfographic = null,
  onCancelReply,
  onSent,
}: {
  conversationId: string
  replyingTo?: MessageView | null
  // This conversation's contact name + real booking payload -- resolves a template variable
  // bound to a data field (src/lib/booking/variable-fields.ts) at selection time, and backs
  // the manual "Isi dari data..." picker for anything left unbound.
  contactName?: string | null
  bookingData?: BookingData | null
  // The pinned sandbox conversation (src/lib/test-conversation.ts): every send here is
  // simulated as if it were the customer's own inbound message, dispatched through
  // /api/conversations/[id]/test-message instead of /api/send, so nothing ever reaches a
  // real WhatsApp number. Channel/attachments/templates are all agent-outbound concepts
  // that don't apply to "typing as the customer", so they're hidden in this mode.
  isTest?: boolean
  /**
   * Mode uji tanpa WA (nomor whitelist, `Conversation.dryRun`): admin memilih mengetik sebagai TAMU (pesan masuk buatan
   * lewat test-message, memicu bot + aksi booking) atau sebagai JVTO (/api/send biasa). Server mencatat setiap kiriman
   * tanpa meneruskannya ke WhatsApp (src/lib/send.ts).
   */
  dryRun?: boolean
  /** Platform percakapan (null = WhatsApp, sama seperti send.ts). Hanya dipakai `followUp`. */
  platform?: string | null
  /** Waktu pesan masuk terakhir -- jendela layanan Meta dihitung dari sini. Hanya dipakai `followUp`. */
  lastInboundAt?: string | null
  /**
   * Operator tiba dari "Follow up" di antrean (`&followup=1`). Sekali per pemasangan: kalau
   * jendela layanan tertutup (`followUpNeedsTemplate`), pemilih template dibuka; kalau tidak,
   * kursor ditaruh di kotak balasan. Tidak satu pun mengirim -- memilih template resmi tetap
   * butuh klik, dan template bervariabel membuka form isian dulu.
   */
  followUp?: boolean
  /** Mode balasan tampil menempel di kiri kotak tulis; email tidak mengirim prop ini. */
  replyMode?: ReplyMode
  onReplyModeChange?: (mode: ReplyMode) => void
  onRegenerateSuggestion?: () => void
  /** Pilihan Suggest yang disimpan sampai operator meminta generate ulang. */
  suggestionOptions?: string[]
  /** Menutup input dengan indikator singkat selama draft Suggest sedang dibuat. */
  suggestionLoading?: boolean
  /** Gambar pustaka yang cocok dengan usulan; ikut terkirim bila operator memilih salah satu usulan. */
  suggestionInfographic?: { id: string; judul: string; url: string; reason: string } | null
  onCancelReply?: () => void
  onSent: (m: MessageView) => void
}) {
  const variableFields = bookingVariableFields(contactName, bookingData)
  const [text, setText] = useState('')
  // Mode uji tanpa WA: bawaan mengetik sebagai tamu (David); bisa diganti ke JVTO.
  const [asGuest, setAsGuest] = useState(true)
  const typingAsGuest = isTest || (dryRun && asGuest)
  // Seeded from the org-wide Settings.defaultChannel ("Default jalur kirim" in Pengaturan)
  // below, not left as a hardcoded literal: ComposeBox always puts an explicit `channel` in
  // its /api/send body, so a hardcoded 'OFFICIAL' here made that setting dead configuration
  // for every human-agent send. 'OFFICIAL' remains the fallback for the pre-fetch render and
  // for a failed settings fetch. Tidak ada lagi pemilih manual di UI -- jalur kirim sepenuhnya
  // mengikuti setelan org, tidak bisa ditimpa per pesan.
  const [channel, setChannel] = useState<'OFFICIAL' | 'UNOFFICIAL'>('OFFICIAL')
  // true setelah GET /api/settings selesai (berhasil atau gagal). `followUp` menunggu ini:
  // sebelum itu `channel` masih nilai cadangan, dan keputusan template-atau-tidak bergantung
  // pada kanal yang benar-benar akan dipakai.
  const [channelSettled, setChannelSettled] = useState(false)
  const followUpHandledRef = useRef(false)
  // Follow up Messenger/Instagram di luar jendela 24 jam: peringatan saja, kirim tidak diblokir.
  // Diturunkan saat render (bukan state dari efek), jadi ikut benar kalau pesan masuk baru tiba.
  const windowWarning = followUp && !isTest && followUpWindowWarning({ platform, lastInboundAt })
  const [sending, setSending] = useState(false)
  const [templates, setTemplates] = useState<QuickReplyTemplate[]>([])
  const [officialTemplates, setOfficialTemplates] = useState<OfficialTemplate[]>([])
  const [pickerOpen, setPickerOpen] = useState(false)
  const [templateError, setTemplateError] = useState<string | null>(null)
  const [sendError, setSendError] = useState<string | null>(null)
  const [attachment, setAttachment] = useState<UploadedMedia | null>(null)
  const [pendingFile, setPendingFile] = useState<PendingFile | null>(null)
  const [uploading, setUploading] = useState(false)
  const [attachmentError, setAttachmentError] = useState<string | null>(null)
  const [attachMenuOpen, setAttachMenuOpen] = useState(false)
  const [modeMenuOpen, setModeMenuOpen] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const attachMenuRef = useRef<HTMLDivElement>(null)
  const modeMenuRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  // The OFFICIAL template currently being filled in (its variables need values before it can
  // be dispatched) -- null means the picker is just showing the list, not a param form.
  const [templateForm, setTemplateForm] = useState<OfficialTemplate | null>(null)
  const [templateParamValues, setTemplateParamValues] = useState<string[]>([])
  const [templateSending, setTemplateSending] = useState(false)
  // QUICK_REPLY {{n}} variables -- mirrors templateForm/templateParamValues above, but for the
  // plain-text quick-reply path (no Cloud API dispatch, no LTO/COUPON runtime fields). null
  // means the picker is just showing the list, not a param form.
  const [quickReplyForm, setQuickReplyForm] = useState<{ template: QuickReplyTemplate; varNumbers: number[] } | null>(null)
  const [quickReplyParamValues, setQuickReplyParamValues] = useState<string[]>([])
  // LTO/COUPON runtime values -- both are per-send, never reused from the template's own
  // submission-time example/placeholder (see submitLtoTemplate/submitCouponTemplate).
  const [ltoExpiration, setLtoExpiration] = useState('')
  const [couponCode, setCouponCode] = useState('')

  // Composer tumbuh bersama isi seperti WhatsApp, tetapi berhenti pada batas CSS lalu memakai
  // scroll internal. Menyetel tinggi DOM langsung menghindari state/render tambahan per ketikan.
  useLayoutEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) return
    textarea.style.height = 'auto'
    const maxHeight = Number.parseFloat(getComputedStyle(textarea).maxHeight) || 160
    const nextHeight = Math.min(textarea.scrollHeight, maxHeight)
    textarea.style.height = `${nextHeight}px`
    textarea.style.overflowY = textarea.scrollHeight > maxHeight ? 'auto' : 'hidden'
  }, [text])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch('/api/settings')
        // No optimistic seeding: a non-ok response or a network failure leaves
        // the compose box on the 'OFFICIAL' fallback rather than on some
        // half-read value.
        if (res.ok) {
          const s = (await res.json()) as { defaultChannel?: 'OFFICIAL' | 'UNOFFICIAL' }
          if (!cancelled && (s.defaultChannel === 'OFFICIAL' || s.defaultChannel === 'UNOFFICIAL')) {
            setChannel(s.defaultChannel)
          }
        }
      } catch {
        // Fall back to 'OFFICIAL' — an unreachable settings endpoint must not
        // leave the agent unable to send.
      }
      if (!cancelled) setChannelSettled(true)
    })()
    return () => {
      cancelled = true
    }
  }, [])

  // `&followup=1`: dijalankan sekali begitu kanal dan data thread siap (ThreadView baru
  // meneruskan `followUp` setelah pesan dan detail percakapan termuat). Room tes tidak punya
  // template, jadi di sana selalu fokus ke kotak tulis.
  useEffect(() => {
    if (!followUp) {
      followUpHandledRef.current = false
      return
    }
    if (!channelSettled || followUpHandledRef.current) return
    followUpHandledRef.current = true
    if (!isTest && followUpNeedsTemplate({ platform, channel, lastInboundAt })) {
      void openTemplatePicker()
    } else {
      textareaRef.current?.focus()
    }
    // Penjaga ref di atas yang memastikan pemicu ini hanya berjalan sekali per permintaan,
    // meski dependensinya (mis. pesan masuk baru lewat SSE) berubah sesudahnya.
  }, [followUp, channelSettled, isTest, platform, channel, lastInboundAt])

  // Same dismiss-on-outside-click/Escape pattern as AppNav's account menu.
  useEffect(() => {
    if (!attachMenuOpen) return
    function onPointerDown(e: MouseEvent) {
      if (!attachMenuRef.current?.contains(e.target as Node)) setAttachMenuOpen(false)
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setAttachMenuOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [attachMenuOpen])

  useEffect(() => {
    if (!modeMenuOpen) return
    function onPointerDown(e: MouseEvent) {
      if (!modeMenuRef.current?.contains(e.target as Node)) setModeMenuOpen(false)
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setModeMenuOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [modeMenuOpen])

  // The local preview blob: URL is only ever useful for as long as this component (or this
  // particular selection) is alive -- revoking it whenever a selection is replaced or cleared
  // avoids leaking one blob per attachment for the lifetime of the tab.
  function clearPendingFile() {
    setPendingFile((prev) => {
      if (prev) URL.revokeObjectURL(prev.previewUrl)
      return null
    })
  }

  // The agent's typed message is real work that only exists in this input. A non-ok /api/send
  // response (an expired session's 401, or a 500) used to be read as if it were a Message:
  // `onSent` appended a bubble with `id: undefined` (a duplicate React key the second time it
  // failed) and an empty delivery badge, and `setText('')` threw away what they had written
  // mid-conversation with a customer. So: confirm the send first, and on failure keep the
  // text exactly where it is and say so inline — same rule as the template picker above.
  async function send() {
    if ((!text.trim() && !attachment) || sending || uploading) return
    setSendError(null)
    setSending(true)
    try {
      const res = await fetch(typingAsGuest ? `/api/conversations/${conversationId}/test-message` : '/api/send', {
        method: 'POST',
        body: JSON.stringify(
          typingAsGuest
            ? { text }
            : { conversationId, text: text || undefined, channel, replyToId: replyingTo?.id, media: attachment ?? undefined }
        ),
      })
      if (!res.ok) {
        // fetchJson isn't used here: on a 401 it navigates away immediately, which would
        // discard the draft just as surely as clearing the input did. Losing a half-written
        // reply is the exact failure this fixes, so the message stays on screen and the agent
        // decides when to re-authenticate.
        setSendError(
          res.status === 401 ? 'Sesi berakhir — masuk kembali lalu kirim ulang' : 'Gagal mengirim pesan — coba lagi'
        )
        return
      }
      const message = await res.json()
      // A test-room send simulates the customer's own inbound message -- the bot's reply (if
      // any) arrives separately through the same SSE broadcast a real inbound message would
      // trigger (see ThreadView's message.created handler), not from this response.
      onSent(
        typingAsGuest
          ? {
              id: message.id,
              direction: 'INBOUND',
              content: text,
              channel: message.channel,
              sentBy: 'CUSTOMER',
              deliveryStatus: message.deliveryStatus,
              createdAt: message.createdAt,
              botTrace: null,
              type: 'text',
              mediaUrl: null,
              mimeType: null,
              fileName: null,
              replyTo: null,
            }
          : {
              id: message.id,
              direction: 'OUTBOUND',
              content: text || null,
              channel,
              sentBy: 'AGENT',
              deliveryStatus: message.deliveryStatus,
              createdAt: new Date().toISOString(),
              botTrace: null,
              // The attachment's own upload URL, not anything the API response carries -- it's
              // already a normal https URL (see /api/uploads), renderable as-is without waiting
              // for a later re-fetch to resolve it through the Official-channel media proxy.
              type: attachment?.type,
              mediaUrl: attachment?.url ?? null,
              mimeType: attachment?.mimeType ?? null,
              fileName: attachment?.fileName ?? null,
              replyTo: replyingTo ? { id: replyingTo.id, content: replyingTo.content, type: replyingTo.type ?? 'text', sentBy: replyingTo.sentBy } : null,
            }
      )
      setText('')
      setAttachment(null)
      clearPendingFile()
    } catch {
      setSendError('Gagal mengirim pesan — coba lagi')
    } finally {
      setSending(false)
    }
  }

  async function uploadAttachment(file: File) {
    setAttachmentError(null)
    setUploading(true)
    try {
      const form = new FormData()
      form.append('file', file)
      const res = await fetch('/api/uploads', { method: 'POST', body: form })
      const data = await res.json()
      if (!res.ok) {
        setAttachmentError(data?.error ?? 'Gagal mengunggah lampiran')
        clearPendingFile()
        return
      }
      setAttachment(data as UploadedMedia)
    } catch {
      setAttachmentError('Gagal mengunggah lampiran')
      clearPendingFile()
    } finally {
      setUploading(false)
    }
  }

  function pickAttachment(kind: 'media' | 'document') {
    setAttachMenuOpen(false)
    if (fileInputRef.current) fileInputRef.current.accept = ATTACH_ACCEPT[kind]
    fileInputRef.current?.click()
  }

  function handleAttachmentSelected(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    clearPendingFile()
    setPendingFile({ file, previewUrl: URL.createObjectURL(file), kind: mediaKindFromMime(file.type) })
    uploadAttachment(file)
  }

  // Fetch failures here must not leave the picker in a half-open, silently-broken state
  // (same rule LabelPicker's attach/detach follow) — catch the error, surface it inline,
  // and never call setPickerOpen(true) on a request that didn't actually succeed. Template is
  // one of the three attach-menu options (alongside Foto & Video / Dokumen) rather than its
  // own standalone button, so this only ever opens the picker -- closing it is handled by the
  // "Batal"/selection actions already in the picker itself.
  async function openTemplatePicker() {
    setAttachMenuOpen(false)
    setTemplateError(null)
    try {
      const res = await fetch('/api/templates')
      if (!res.ok) {
        setTemplateError('Gagal memuat template')
        return
      }
      const all = (await res.json()) as TemplateApiRow[]
      setTemplates(all.filter((t) => t.type === 'QUICK_REPLY'))
      // Only APPROVED templates are actually sendable via the real Cloud API dispatch --
      // Meta rejects a send attempt for anything still PENDING/REJECTED, so there is no
      // point offering those here.
      setOfficialTemplates(all.filter((t) => t.type === 'OFFICIAL' && t.metaStatus === 'APPROVED'))
      setPickerOpen(true)
    } catch {
      setTemplateError('Gagal memuat template')
    }
  }

  // A binding chosen at template-creation time (Template.variableBindings, keyed by 1-indexed
  // position) resolves automatically against THIS conversation's contact/booking data -- the
  // agent never has to pick it again per send. A position with no binding just starts blank,
  // same as before; the manual "Isi dari data..." picker (VariableSourceSelect) still covers
  // that case, and either way the agent can edit the pre-filled value before sending.
  function resolveBoundValue(bindings: VariableBindings | undefined, position: number): string {
    const key = bindings?.[String(position)]
    return key ? (resolveVariableField(key, contactName, bookingData) ?? '') : ''
  }

  // A quick reply with no {{n}} placeholders pastes straight into the text input, same as
  // before. One that has them opens the same kind of param form OFFICIAL templates use, so the
  // agent fills real values (bound ones pre-filled, the rest optionally from variableFields)
  // before it lands in the input.
  function selectTemplate(t: QuickReplyTemplate) {
    const varNumbers = extractVariableNumbers(t.body)
    if (varNumbers.length === 0) {
      setText(t.body)
      setPickerOpen(false)
      return
    }
    setQuickReplyForm({ template: t, varNumbers })
    setQuickReplyParamValues(varNumbers.map((n) => resolveBoundValue(t.variableBindings, n)))
  }

  function confirmQuickReply() {
    if (!quickReplyForm) return
    const valuesByNumber = Object.fromEntries(
      quickReplyForm.varNumbers.map((n, i) => [n, quickReplyParamValues[i] ?? ''])
    )
    setText(interpolateVariables(quickReplyForm.template.body, valuesByNumber))
    setPickerOpen(false)
    setQuickReplyForm(null)
    setQuickReplyParamValues([])
  }

  function selectOfficialTemplate(t: OfficialTemplate) {
    // LTO/COUPON always need a runtime value only the agent can supply (a real expiration or
    // a real code) -- unlike a variable-less BASIC/CAROUSEL template, there's no zero-input
    // path to dispatch these immediately.
    if ((t.variables && t.variables.length > 0) || t.format === 'LTO' || t.format === 'COUPON') {
      setTemplateForm(t)
      setTemplateParamValues((t.variables ?? []).map((_, i) => resolveBoundValue(t.variableBindings, i + 1)))
      setLtoExpiration('')
      setCouponCode('')
      return
    }
    sendTemplate(t, [])
  }

  // Dispatches a real Cloud API template message (type: 'template'), as opposed to
  // selectTemplate above, which just pastes a QUICK_REPLY's body into the plain-text input.
  // `ltoExpiration`/`couponCode` are read from component state rather than taken as arguments:
  // the only caller that can ever have them populated is the "Kirim Template" button below,
  // which already has them in scope via the same closure.
  async function sendTemplate(t: OfficialTemplate, bodyParams: string[]) {
    setSendError(null)
    setTemplateSending(true)
    try {
      const res = await fetch('/api/send/template', {
        method: 'POST',
        body: JSON.stringify({
          conversationId,
          templateId: t.id,
          bodyParams,
          expirationTimeMs: t.format === 'LTO' && ltoExpiration ? new Date(ltoExpiration).getTime() : undefined,
          couponCode: t.format === 'COUPON' && couponCode ? couponCode : undefined,
        }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => null)
        setSendError(data?.error ?? 'Gagal mengirim template')
        return
      }
      const message = await res.json()
      onSent({
        id: message.id,
        direction: 'OUTBOUND',
        content: message.content,
        channel: 'OFFICIAL',
        sentBy: 'AGENT',
        deliveryStatus: message.deliveryStatus,
        createdAt: new Date().toISOString(),
        botTrace: null,
        type: 'template',
        templatePayload: message.templatePayload,
      })
      setPickerOpen(false)
      setTemplateForm(null)
      setTemplateParamValues([])
      setLtoExpiration('')
      setCouponCode('')
    } catch {
      setSendError('Gagal mengirim template')
    } finally {
      setTemplateSending(false)
    }
  }

  const templatesByCategory = templates.reduce<Record<string, QuickReplyTemplate[]>>((acc, t) => {
    const category = t.category ?? UNCATEGORIZED_LABEL
    ;(acc[category] ??= []).push(t)
    return acc
  }, {})

  return (
    // Kotak tulis desain artifact (.comp): kotak teks, lalu satu baris alat (Template, Lampiran) dan Kirim.
    // Formulir template/balasan cepat dan pratinjau lampiran memakai komponen lama di dalam .legacy-skin.
    <div className="comp">
      {replyingTo && (
        <div className="dbar">
          <div style={{ flex: 1, minWidth: 0 }}>
            <b className="sm">Membalas {SENDER_LABEL[replyingTo.sentBy] ?? replyingTo.sentBy}</b>
            <div className="mut sm" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {replyingTo.content ? formatWhatsAppText(replyingTo.content) : replyingTo.type && replyingTo.type !== 'text' ? `[${replyingTo.type}]` : ''}
            </div>
          </div>
          <button type="button" className="btn sm" aria-label="Batalkan balasan" onClick={onCancelReply}>Batal</button>
        </div>
      )}
      {dryRun && (
        <div className="dbar" role="group" aria-label="Kirim sebagai">
          <span className="sm" style={{ color: 'var(--warn)', flex: 1 }}>Mode uji -- tidak terkirim ke WhatsApp. Kirim sebagai:</span>
          <button type="button" className={'btn sm' + (asGuest ? ' pri' : '')} onClick={() => setAsGuest(true)} aria-pressed={asGuest}>
            Tamu
          </button>
          <button type="button" className={'btn sm' + (asGuest ? '' : ' pri')} onClick={() => setAsGuest(false)} aria-pressed={!asGuest}>
            JVTO
          </button>
        </div>
      )}
      {attachmentError && (
        <p role="alert" className="sm" style={{ margin: 0, color: 'var(--bad)' }}>
          {attachmentError}
        </p>
      )}
      {attachment && !pendingFile && (
        <div className="relative w-fit max-w-40 rounded-md border border-line bg-surface-sunken p-1.5" data-testid="composer-attachment">
          <button
            type="button"
            onClick={() => setAttachment(null)}
            aria-label="Buang gambar"
            className="focus-ring absolute -top-2 -right-2 flex size-5 items-center justify-center rounded-full bg-ink text-white hover:bg-ink/85"
          >
            <X aria-hidden="true" className="size-3" strokeWidth={2.5} />
          </button>
          <ImagePreviewButton src={attachment.url} alt={attachment.fileName} className="block w-full" imgClassName="h-28 w-full rounded object-cover" />
        </div>
      )}
      {(pendingFile || pickerOpen) && (
        <div className="legacy-skin comp-legacy">
          {pendingFile && (
            <div className="relative w-fit max-w-40 rounded-md border border-line bg-surface-sunken p-1.5">
              <button
                type="button"
                onClick={() => {
                  clearPendingFile()
                  setAttachment(null)
                }}
                aria-label="Batalkan lampiran"
                className="focus-ring absolute -top-2 -right-2 flex size-5 items-center justify-center rounded-full bg-ink text-white hover:bg-ink/85"
              >
                <X aria-hidden="true" className="size-3" strokeWidth={2.5} />
              </button>
              {pendingFile.kind === 'image' ? (
                <img src={pendingFile.previewUrl} alt={pendingFile.file.name} className="h-28 w-full rounded object-cover" />
              ) : pendingFile.kind === 'video' ? (
                // No controls -- this is a compose-time preview, not a player.
                <video src={pendingFile.previewUrl} className="h-28 w-full rounded object-cover" muted />
              ) : (
                <div className="flex items-center gap-1.5 px-1 py-6 text-xs text-ink">
                  {(() => {
                    const Icon = ATTACHMENT_ICON[pendingFile.kind]
                    return <Icon aria-hidden="true" className="size-4 shrink-0 text-ink-subtle" strokeWidth={1.75} />
                  })()}
                  <span className="min-w-0 truncate">{pendingFile.file.name}</span>
                </div>
              )}
              {uploading && <p className="mt-1 text-center text-[10px] text-ink-muted">Mengunggah...</p>}
            </div>
          )}
      {pickerOpen && templateForm && (
        <Card className="space-y-3 p-3">
          <h4 className="text-base font-semibold text-ink">Kirim Template: {templateForm.name}</h4>
          {templateForm.variables?.map((varName, i) => (
            <div key={varName} className="space-y-1">
              <label htmlFor={`tpl-param-${i}`} className="text-xs font-medium text-ink-muted">
                {varName}
              </label>
              <div className="flex gap-1.5">
                <Input
                  id={`tpl-param-${i}`}
                  aria-label={varName}
                  value={templateParamValues[i] ?? ''}
                  onChange={(e) =>
                    setTemplateParamValues((prev) => prev.map((v, idx) => (idx === i ? e.target.value : v)))
                  }
                />
                <VariableSourceSelect
                  fields={variableFields}
                  onPick={(value) => setTemplateParamValues((prev) => prev.map((v, idx) => (idx === i ? value : v)))}
                />
              </div>
            </div>
          ))}
          {templateForm.format === 'LTO' && (
            <div className="space-y-1">
              <label htmlFor="tpl-lto-expiration" className="text-xs font-medium text-ink-muted">
                Waktu kadaluarsa penawaran
              </label>
              <Input
                id="tpl-lto-expiration"
                aria-label="Waktu kadaluarsa penawaran"
                type="datetime-local"
                value={ltoExpiration}
                onChange={(e) => setLtoExpiration(e.target.value)}
              />
            </div>
          )}
          {templateForm.format === 'COUPON' && (
            <div className="space-y-1">
              <label htmlFor="tpl-coupon-code" className="text-xs font-medium text-ink-muted">
                Kode kupon
              </label>
              <Input
                id="tpl-coupon-code"
                aria-label="Kode kupon"
                value={couponCode}
                onChange={(e) => setCouponCode(e.target.value)}
              />
            </div>
          )}
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              disabled={
                templateSending ||
                (templateForm.format === 'LTO' && !ltoExpiration) ||
                (templateForm.format === 'COUPON' && !couponCode.trim())
              }
              onClick={() => sendTemplate(templateForm, templateParamValues)}
            >
              Kirim Template
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setTemplateForm(null)}>
              Batal
            </Button>
          </div>
        </Card>
      )}
      {pickerOpen && quickReplyForm && (
        <Card className="space-y-3 p-3">
          <h4 className="text-base font-semibold text-ink">Balasan Cepat: {quickReplyForm.template.name}</h4>
          {quickReplyForm.varNumbers.map((n, i) => (
            <div key={n} className="space-y-1">
              <label htmlFor={`qr-param-${i}`} className="text-xs font-medium text-ink-muted">
                {`{{${n}}}`}
              </label>
              <div className="flex gap-1.5">
                <Input
                  id={`qr-param-${i}`}
                  aria-label={`{{${n}}}`}
                  value={quickReplyParamValues[i] ?? ''}
                  onChange={(e) =>
                    setQuickReplyParamValues((prev) => prev.map((v, idx) => (idx === i ? e.target.value : v)))
                  }
                />
                <VariableSourceSelect
                  fields={variableFields}
                  onPick={(value) => setQuickReplyParamValues((prev) => prev.map((v, idx) => (idx === i ? value : v)))}
                />
              </div>
            </div>
          ))}
          <div className="flex gap-2">
            <Button type="button" size="sm" onClick={confirmQuickReply}>
              Gunakan Balasan
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setQuickReplyForm(null)
                setQuickReplyParamValues([])
              }}
            >
              Batal
            </Button>
          </div>
        </Card>
      )}
      {pickerOpen && !templateForm && !quickReplyForm && (
        <Card className="max-h-80 space-y-3 overflow-y-auto p-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-semibold tracking-wide text-ink-subtle uppercase">
              {channel === 'OFFICIAL' ? 'TEMPLATE RESMI (META)' : 'BALASAN CEPAT'}
            </h4>
            <IconButton
              size="sm"
              label="Tutup daftar template"
              icon={<X strokeWidth={2} />}
              onClick={() => setPickerOpen(false)}
            />
          </div>
          {/* Only the templates sendable on whichever channel is currently selected: an
              OFFICIAL template is a real Cloud API dispatch (see sendTemplate) that has no
              Unofficial equivalent, and a QUICK_REPLY template never goes through Meta at all
              -- it just pastes its body into the plain-text input, which only makes sense for
              the channel actually selected below. */}
          {channel === 'OFFICIAL' ? (
            officialTemplates.length === 0 ? (
              <p className="py-4 text-center text-sm text-ink-muted">Belum ada template resmi yang disetujui.</p>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                {officialTemplates.map((t) => (
                  <TemplatePreviewBubble key={t.id} template={t} onClick={() => selectOfficialTemplate(t)} />
                ))}
              </div>
            )
          ) : templates.length === 0 ? (
            <p className="py-4 text-center text-sm text-ink-muted">Belum ada balasan cepat.</p>
          ) : (
            Object.entries(templatesByCategory).map(([category, items]) => (
              <div key={category} className="space-y-1.5">
                {/* .toUpperCase() transforms the actual text node (not just CSS text-transform)
                    so a category heading can never collide with an item's own `name` text when
                    they happen to be the same string — RTL's getByText/findByText would otherwise
                    throw on the ambiguous match. */}
                <h5 className="text-[10px] font-semibold tracking-wide text-ink-subtle">
                  {category.toUpperCase()}
                </h5>
                <div className="grid grid-cols-2 gap-2">
                  {items.map((t) => (
                    <TemplatePreviewBubble key={t.id} template={{ ...t, format: 'TEXT' }} onClick={() => selectTemplate(t)} />
                  ))}
                </div>
              </div>
            ))
          )}
        </Card>
      )}
        </div>
      )}
      {windowWarning && (
        <p role="status" className="sm" style={{ margin: 0, color: 'var(--warn)' }}>
          Jendela 24 jam sudah tertutup — pesan kemungkinan ditolak Meta.
        </p>
      )}
      {templateError && (
        <p role="alert" className="sm" style={{ margin: 0, color: 'var(--bad)' }}>
          {templateError}
        </p>
      )}
      {sendError && (
        <p role="alert" className="sm" style={{ margin: 0, color: 'var(--bad)' }}>
          {sendError}
        </p>
      )}
      <div className="compose-line">
        {replyMode && onReplyModeChange && (
          <div className="reply-mode-controls" ref={modeMenuRef}>
            <button
              type="button"
              className="reply-mode-button"
              aria-label={`Mode balasan: ${REPLY_MODE_OPTIONS.find(([mode]) => mode === replyMode)?.[1] ?? replyMode}`}
              aria-haspopup="menu"
              aria-expanded={modeMenuOpen}
              disabled={suggestionLoading}
              onClick={() => setModeMenuOpen((open) => !open)}
            >
              <span>{REPLY_MODE_OPTIONS.find(([mode]) => mode === replyMode)?.[1] ?? replyMode}</span>
              <ChevronDown aria-hidden="true" />
            </button>
            {modeMenuOpen && (
              <>
              <div className="reply-mode-backdrop" aria-hidden="true" onClick={() => setModeMenuOpen(false)} />
              <div className="reply-mode-popup" role="menu" aria-label="Mode dan usulan balasan">
                <div className="reply-mode-popup-head">
                  <strong>Pilih mode balasan</strong>
                  <button
                    type="button"
                    className="reply-mode-close"
                    aria-label="Tutup pilihan mode"
                    onClick={() => setModeMenuOpen(false)}
                  >
                    <X aria-hidden="true" />
                  </button>
                </div>
                {REPLY_MODE_OPTIONS.map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    role="menuitemradio"
                    aria-checked={replyMode === mode}
                    onClick={() => {
                      if (mode === 'SUGGEST') {
                        // Popup tetap terbuka: loading dan tiga hasil muncul di tempat yang sama.
                        // Hasil lama dipakai kembali sampai operator secara eksplisit generate ulang.
                        if (replyMode !== 'SUGGEST' || suggestionOptions.length === 0) onReplyModeChange(mode)
                        return
                      }
                      setModeMenuOpen(false)
                      if (mode !== replyMode) onReplyModeChange(mode)
                    }}
                  >
                    {label}
                  </button>
                ))}
                {replyMode === 'SUGGEST' && (
                  <div className="suggestion-picker" aria-live="polite">
                    {suggestionLoading ? (
                      <div role="status" className="suggestion-picker-loading">
                        <RefreshCw aria-hidden="true" />
                        Membuat 3 usulan...
                      </div>
                    ) : (
                      <>
                        {suggestionOptions.map((option, index) => (
                          <button
                            key={`${index}:${option}`}
                            type="button"
                            className="suggestion-option"
                            aria-label={`Pilih usulan ${index + 1}`}
                            onClick={() => {
                              setText(option)
                              if (suggestionInfographic && !pendingFile) {
                                setAttachment({
                                  url: suggestionInfographic.url,
                                  type: 'image',
                                  mimeType: 'image/jpeg',
                                  fileName: `${suggestionInfographic.id}.jpg`,
                                })
                              }
                              setModeMenuOpen(false)
                              window.setTimeout(() => textareaRef.current?.focus(), 0)
                            }}
                          >
                            <b>Usulan {index + 1}</b>
                            <span>{formatWhatsAppText(option)}</span>
                          </button>
                        ))}
                        {suggestionInfographic && suggestionOptions.length > 0 && (
                          <div className="suggestion-infographic" data-testid="suggestion-infographic">
                            <ImagePreviewButton src={suggestionInfographic.url} alt={suggestionInfographic.judul} imgHeight={64} />
                            <span>Gambar ikut terkirim bila usulan dipilih: {suggestionInfographic.judul}</span>
                          </div>
                        )}
                        {onRegenerateSuggestion && suggestionOptions.length > 0 && (
                          <button type="button" className="suggestion-regenerate" onClick={onRegenerateSuggestion}>
                            <RefreshCw aria-hidden="true" />
                            Generate ulang
                          </button>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
              </>
            )}
          </div>
        )}
        <div className="composer-input-wrap" aria-busy={suggestionLoading}>
          <textarea
            ref={textareaRef}
            value={text}
            disabled={suggestionLoading}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              // Plain Enter sends. Shift/Ctrl/Cmd+Enter falls through to the textarea's own
              // default behavior (insert a newline) -- nothing to handle for those explicitly.
              if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
                e.preventDefault()
                send()
              }
            }}
            placeholder={
              isTest
                ? 'Ketik sebagai customer untuk menguji bot...'
                : dryRun
                  ? asGuest
                    ? 'Ketik sebagai tamu (uji, tidak terkirim ke WhatsApp)...'
                    : 'Ketik sebagai JVTO (uji, tidak terkirim ke WhatsApp)...'
                  : COMPOSER_PLACEHOLDER
            }
            aria-label="Pesan"
            rows={1}
          />
          {suggestionLoading && (
            <div className="suggestion-loading" role="status">
              <span aria-hidden="true" />
              Membuat saran…
            </div>
          )}
        </div>
        <button type="button" className="btn pri sm" id="snd" onClick={send} disabled={sending || uploading || suggestionLoading}>
          Kirim
        </button>
      </div>
      <div className="tools">
        <div className="tl2">
          {!typingAsGuest && (
            <>
              <button type="button" className="btn sm" onClick={openTemplatePicker}>
                Template
              </button>
              <input ref={fileInputRef} type="file" hidden onChange={handleAttachmentSelected} />
              <div ref={attachMenuRef} style={{ position: 'relative' }}>
                <button
                  type="button"
                  className="btn sm"
                  aria-expanded={attachMenuOpen}
                  aria-haspopup="menu"
                  onClick={() => setAttachMenuOpen((prev) => !prev)}
                  disabled={uploading}
                >
                  Lampiran
                </button>
                {attachMenuOpen && (
                  <div role="menu" className="udrop" style={{ left: 0, right: 'auto', top: 'auto', bottom: 'calc(100% + 6px)', minWidth: 180 }}>
                    <button type="button" role="menuitem" onClick={() => pickAttachment('media')}>
                      Foto &amp; Video
                    </button>
                    <button type="button" role="menuitem" onClick={() => pickAttachment('document')}>
                      Dokumen
                    </button>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
