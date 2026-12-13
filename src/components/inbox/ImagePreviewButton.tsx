"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

/** Thumbnail yang bisa diklik: membuka popup gambar besar untuk dilihat sebelum dikirim. */
export function ImagePreviewButton({
  src,
  alt,
  className,
  imgClassName,
  imgHeight,
}: {
  src: string;
  alt: string;
  className?: string;
  imgClassName?: string;
  imgHeight?: number;
}) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    // Fase capture di window + stopPropagation: Escape hanya menutup pratinjau, bukan popup Suggest di bawahnya.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setOpen(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);

  return (
    <>
      <button
        type="button"
        className={className}
        aria-label={`Lihat gambar: ${alt}`}
        onClick={() => setOpen(true)}
        style={{ cursor: "zoom-in", padding: 0, border: 0, background: "none" }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt={alt} className={imgClassName} height={imgHeight} />
      </button>
      {open &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Pratinjau gambar: ${alt}`}
            data-testid="image-preview-dialog"
            onClick={() => setOpen(false)}
            // Dialog ada di body, di luar popup Suggest: tanpa ini klik di dalamnya dianggap klik luar dan menutup popup induk.
            onMouseDown={(e) => e.stopPropagation()}
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 2000,
              background: "rgba(0,0,0,.75)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: 16,
            }}
          >
            <button
              type="button"
              aria-label="Tutup pratinjau"
              onClick={() => setOpen(false)}
              style={{
                position: "absolute",
                top: 12,
                right: 16,
                color: "#fff",
                fontSize: 28,
                lineHeight: 1,
                background: "none",
                border: 0,
                cursor: "pointer",
              }}
            >
              ×
            </button>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={src}
              alt={alt}
              onClick={(e) => e.stopPropagation()}
              style={{
                maxWidth: "100%",
                maxHeight: "100%",
                objectFit: "contain",
                borderRadius: 8,
              }}
            />
          </div>,
          document.body,
        )}
    </>
  );
}
