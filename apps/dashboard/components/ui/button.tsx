import { cva, type VariantProps } from "class-variance-authority";
import type { ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl text-sm font-medium transition-[transform,background-color,box-shadow,color,border-color] duration-200 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        honey:
          "bg-gradient-to-b from-honey-2 to-honey text-[#1a1203] shadow-[0_1px_0_rgb(255_255_255/0.35)_inset,0_8px_22px_-10px_var(--color-honey)] hover:shadow-[0_1px_0_rgb(255_255_255/0.35)_inset,0_12px_30px_-10px_var(--color-honey)] hover:brightness-105",
        outline: "border border-line-2 bg-panel-2/60 text-ink hover:border-honey/50 hover:bg-raise",
        ghost: "text-ink-2 hover:bg-raise hover:text-ink",
        danger: "border border-danger/40 bg-danger/10 text-danger hover:bg-danger/20",
      },
      size: { sm: "h-8 px-3 text-[13px]", md: "h-10 px-4", lg: "h-11 px-5 text-[15px]", icon: "size-9" },
    },
    defaultVariants: { variant: "outline", size: "md" },
  },
);

export function Button({ className, variant, size, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & VariantProps<typeof buttonVariants>) {
  return <button type="button" className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}
