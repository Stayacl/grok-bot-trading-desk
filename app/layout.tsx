import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Grok Bot Score Desk",
  description: "Score desk memecoin Solana. Papier par défaut, achat au score.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="fr">
      <body>{children}</body>
    </html>
  );
}
