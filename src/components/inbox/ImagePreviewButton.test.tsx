import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { ImagePreviewButton } from './ImagePreviewButton'

describe('ImagePreviewButton', () => {
  it('membuka popup gambar besar saat diklik dan menutupnya lewat tombol, latar, dan Escape', () => {
    render(<ImagePreviewButton src="https://x.test/a.jpg" alt="MPV" />)
    expect(screen.queryByTestId('image-preview-dialog')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Lihat gambar: MPV' }))
    expect(screen.getByTestId('image-preview-dialog')).toBeInTheDocument()
    expect(screen.getAllByAltText('MPV')).toHaveLength(2)

    fireEvent.click(screen.getByRole('button', { name: 'Tutup pratinjau' }))
    expect(screen.queryByTestId('image-preview-dialog')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Lihat gambar: MPV' }))
    fireEvent.click(screen.getByTestId('image-preview-dialog'))
    expect(screen.queryByTestId('image-preview-dialog')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Lihat gambar: MPV' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByTestId('image-preview-dialog')).not.toBeInTheDocument()
  })
})
