import type { Metadata } from "next";
import "./globals.css";
import "./auth.css";

export const metadata: Metadata = {
  title: "OX — Agentic Operations Platform",
  description: "Configure agents and automations to monitor signals, coordinate workflows and execute governed tasks in the background.",
  applicationName: "OX",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>{children}</body>
    </html>
  );
}
