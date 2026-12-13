import type { InputHTMLAttributes, ReactNode, TextareaHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

const base =
  "w-full rounded-xl border border-line-2 bg-bg/60 px-3.5 text-[14px] text-ink placeholder:text-faint outline-none transition-[border-color,box-shadow] duration-200 focus:border-honey/70 focus:shadow-[0_0_0_4px_color-mix(in_oklab,var(--color-honey)_16%,transparent)]";

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn(base, "h-10", className)} {...props} />;
}

export function Textarea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cn(base, "min-h-28 resize-y py-2.5 leading-relaxed", className)} {...props} />;
}

export function Label({ children, htmlFor }: { children: ReactNode; htmlFor: string }) {
  return (
    <label htmlFor={htmlFor} className="mb-1.5 block text-[12px] font-medium uppercase tracking-[0.08em] text-muted">
      {children}
    </label>
  );
}
