import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "HiveLink",
  description: "Many agents. One shared mind.",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { themeColor: "#0a0805", colorScheme: "dark" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-dvh">{children}</body>
    </html>
  );
}
