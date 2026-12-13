import { cva, type VariantProps } from "class-variance-authority";
import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";

const badgeVariants = cva("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium tracking-wide", {
  variants: {
    tone: {
      honey: "border-honey/35 bg-honey/10 text-honey-2",
      muted: "border-line-2 bg-raise/70 text-ink-2",
      violet: "border-violet/30 bg-violet/10 text-violet",
      danger: "border-danger/35 bg-danger/10 text-danger",
      ghost: "border-dashed border-line-2 text-muted",
    },
  },
  defaultVariants: { tone: "muted" },
});

export function Badge({ className, tone, ...props }: HTMLAttributes<HTMLSpanElement> & VariantProps<typeof badgeVariants>) {
  return <span className={cn(badgeVariants({ tone }), className)} {...props} />;
}
