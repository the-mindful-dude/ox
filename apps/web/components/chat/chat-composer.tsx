"use client";
import { Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
export function ChatComposer({ value, onChange, onSubmit, busy }: {
  value: string; onChange: (value: string) => void; onSubmit: () => void; busy: boolean;
}) {
  return <form className="ox-chat-composer" onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
    <Textarea aria-label="Message OX" value={value} onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
          event.preventDefault(); onSubmit();
        }
      }} placeholder="Ask OX to investigate, compare, plan or create…" rows={2} maxLength={20000} disabled={busy} />
    <div className="ox-chat-composer-footer"><span>Enter to send · Shift + Enter for a new line</span>
      <Button type="submit" disabled={!value.trim() || busy}>{busy ? "Sending…" : "Send"} <Send size={15} /></Button>
    </div>
  </form>;
}
