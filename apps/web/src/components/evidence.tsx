import type { ReactNode } from 'react'

const EVIDENCE_TYPES = ['application/pdf', 'image/jpeg', 'image/png']
const MAX_EVIDENCE_BYTES = 10 * 1024 * 1024

/**
 * Why the API would refuse this evidence file, if it would. Checked here only to save sending a file
 * that would be refused; the API checks the bytes themselves.
 */
export function evidenceProblem(file: File): 'unsupported_document_type' | 'document_too_large' | null {
  if (!EVIDENCE_TYPES.includes(file.type)) return 'unsupported_document_type'
  return file.size > MAX_EVIDENCE_BYTES ? 'document_too_large' : null
}

/** A labelled evidence file input. The label holds only its text; the hint describes the input. */
export function EvidenceInput({ id, label, hint, note, onFile }: { id: string; label: string; hint: string; note?: ReactNode; onFile: (f: File | null) => void }) {
  return (
    <div className="grid gap-1 text-sm">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      <input
        id={id}
        type="file"
        accept="application/pdf,image/jpeg,image/png"
        aria-describedby={`${id}-hint`}
        className="text-sm file:mr-3 file:rounded-md file:border file:border-input file:bg-background file:px-3 file:py-1.5"
        onChange={(e) => onFile(e.target.files?.[0] ?? null)}
      />
      <span id={`${id}-hint`} className="text-xs text-muted-foreground">
        {hint}
      </span>
      {note}
    </div>
  )
}
