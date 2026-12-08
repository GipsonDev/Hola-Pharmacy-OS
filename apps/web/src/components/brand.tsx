import { Pill } from 'lucide-react'

/** The "hola." wordmark from the prototype. */
export function Brand() {
  return (
    <div className="flex items-center gap-2.5">
      <span className="flex size-8 items-center justify-center rounded-lg bg-accent text-brand">
        <Pill aria-hidden className="size-4" />
      </span>
      <span className="flex flex-col">
        <span className="text-2xl leading-6 font-bold tracking-[-1px] text-brand">
          hola<span className="ml-0.5 text-brand-dot">.</span>
        </span>
        <span className="mt-0.5 text-[9px] font-semibold tracking-[1.5px] text-muted-foreground">PHARMACY OS</span>
      </span>
    </div>
  )
}
