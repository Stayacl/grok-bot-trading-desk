import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Grok Bot Trading Desk",
  description: "Desk de trading memecoin Solana. Papier par défaut, réel sur approbation.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="fr">
      <body>{children}</body>
    </html>
  );
}
