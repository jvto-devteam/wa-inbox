'use client'

import { useEffect, useState } from 'react'

/** Thumbnail yang bisa diklik: membuka popup gambar besar untuk dilihat sebelum dikirim. */
export function ImagePreviewButton({
  src,
  alt,
  className,
  imgClassName,
  imgHeight,
}: {
  src: string
  alt: string
  className?: string
  imgClassName?: string
  imgHeight?: number
}) {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open])

  return (
    <>
      <button type="button" className={className} aria-label={`Lihat gambar: ${alt}`} onClick={() => setOpen(true)} style={{ cursor: 'zoom-in', padding: 0, border: 0, background: 'none' }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt={alt} className={imgClassName} height={imgHeight} />
      </button>
      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Pratinjau gambar: ${alt}`}
          data-testid="image-preview-dialog"
          onClick={() => setOpen(false)}
          style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
        >
          <button
            type="button"
            aria-label="Tutup pratinjau"
            onClick={() => setOpen(false)}
            style={{ position: 'absolute', top: 12, right: 16, color: '#fff', fontSize: 28, lineHeight: 1, background: 'none', border: 0, cursor: 'pointer' }}
          >
            ×
          </button>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={src} alt={alt} onClick={(e) => e.stopPropagation()} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: 8 }} />
        </div>
      )}
    </>
  )
}
