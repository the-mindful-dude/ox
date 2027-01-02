"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { AtSign, Command, Send, CircleStop, X, FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ChatComposerMenu } from "./chat-composer-menu";
import {
  buildPromptWithAttachments, isComposerTextFile, validateComposerFiles, type ComposerAttachment,
} from "@/lib/agent/composer-attachments";

type ConversationReference = { id: number; title: string };
type ComposerCommand = { name: string; description: string; value: string };

const COMMANDS: ComposerCommand[] = [
  { name: "/new", description: "Start a new conversation", value: "new" },
  { name: "/clear", description: "Clear the current draft", value: "clear" },
  { name: "/help", description: "Show prompt shortcuts", value: "help" },
];

export function ChatComposer({ value, onChange, onSubmit, busy, running = false, stopping = false, onStop, references = [], onCommand, onReferenceSelect, focusRequest = 0 }: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (content: string, attachments: ComposerAttachment[]) => Promise<boolean>;
  busy: boolean;
  running?: boolean;
  stopping?: boolean;
  onStop?: () => void;
  references?: ConversationReference[];
  onCommand?: (command: string) => void;
  onReferenceSelect?: (reference: ConversationReference) => void;
  focusRequest?: number;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const keyboardHintId = useId();
  const [activeMenu, setActiveMenu] = useState<"commands" | "references" | null>(null);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const attachmentsRef = useRef<ComposerAttachment[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const uploadingRef = useRef(false);

  const suggestions = useMemo(() => {
    if (activeMenu === "commands") {
      return COMMANDS.filter((item) => item.name.slice(1).startsWith(query.toLowerCase()));
    }
    if (activeMenu === "references") {
      return references.filter((item) => item.title.toLowerCase().includes(query.toLowerCase())).slice(0, 8);
    }
    return [];
  }, [activeMenu, query, references]);

  function resizeTextarea() {
    const element = textareaRef.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 240)}px`;
    element.style.overflowY = element.scrollHeight > 240 ? "auto" : "hidden";
  }

  useEffect(() => { resizeTextarea(); }, [value]);
  useEffect(() => { if (focusRequest > 0) textareaRef.current?.focus(); }, [focusRequest]);

  function updateMenu(nextValue: string, cursor: number) {
    const beforeCursor = nextValue.slice(0, cursor);
    const commandMatch = beforeCursor.match(/(?:^|\s)\/([a-z]*)$/i);
    const referenceMatch = beforeCursor.match(/(^|\s)@([^\s@]*)$/);
    if (commandMatch) {
      setActiveMenu("commands");
      setQuery(commandMatch[1] ?? "");
      setActiveIndex(0);
    } else if (referenceMatch) {
      setActiveMenu("references");
      setQuery(referenceMatch[2] ?? "");
      setActiveIndex(0);
    } else {
      setActiveMenu(null);
      setQuery("");
    }
  }

  function insertAtCursor(insertion: string, tokenLength: number) {
    const element = textareaRef.current;
    const cursor = element?.selectionStart ?? value.length;
    const start = cursor - tokenLength;
    const next = value.slice(0, start) + insertion + value.slice(cursor);
    onChange(next);
    setActiveMenu(null);
    requestAnimationFrame(() => {
      const nextCursor = start + insertion.length;
      element?.focus();
      element?.setSelectionRange(nextCursor, nextCursor);
      resizeTextarea();
    });
  }

  function chooseSuggestion(index: number) {
    const item = suggestions[index];
    if (!item) return;
    if (activeMenu === "commands") {
      const element = textareaRef.current;
      const cursor = element?.selectionStart ?? value.length;
      const match = value.slice(0, cursor).match(/(^|\s)\/[a-z]*$/i);
      const tokenLength = (match?.[0]?.length ?? 0) - (match?.[1]?.length ?? 0);
      if (tokenLength > 0) insertAtCursor("", tokenLength);
      setActiveMenu(null);
      onCommand?.((item as ComposerCommand).value);
      return;
    }
    const reference = item as ConversationReference;
    const element = textareaRef.current;
    const cursor = element?.selectionStart ?? value.length;
    const beforeCursor = value.slice(0, cursor);
    const match = beforeCursor.match(/(^|\s)@([^\s@]*)$/);
    const tokenLength = match ? match[0].length - (match[1]?.length ?? 0) : 1;
    insertAtCursor(`@${reference.title.replaceAll("@", "")} (#${reference.id})`, tokenLength);
    onReferenceSelect?.(reference);
  }

  function replaceAttachments(next: ComposerAttachment[]) {
    attachmentsRef.current = next;
    setAttachments(next);
  }

  async function addFiles(files: File[]) {
    if (uploadingRef.current || files.length === 0) return;
    const current = attachmentsRef.current;
    const allMetadata = [...current, ...files.map((file) => ({ name: file.name, size: file.size }))];
    if (allMetadata.length > 5) { setAttachmentError("Attach no more than five files."); return; }
    if (allMetadata.some((file) => file.size < 1 || file.size > 5 * 1024 * 1024)) {
      setAttachmentError("Each file must be between 1 byte and 5 MB.");
      return;
    }
    if (allMetadata.reduce((total, file) => total + file.size, 0) > 20 * 1024 * 1024) {
      setAttachmentError("The combined attachment size must not exceed 20 MB.");
      return;
    }
    const selectedText = files.filter((file) => isComposerTextFile(file.name));
    const existingText = current.filter((file) => Boolean(file.content));
    const textValidation = validateComposerFiles([
      ...existingText.map(({ name, size }) => ({ name, size })),
      ...selectedText,
    ]);
    if (textValidation) { setAttachmentError(textValidation); return; }

    uploadingRef.current = true;
    setUploading(true);
    setAttachmentError(null);
    let uploadedIds: string[] = [];
    try {
      const form = new FormData();
      files.forEach((file) => form.append("files", file, file.name));
      const response = await fetch("/api/agent/files", { method: "POST", body: form });
      const payload = await response.json().catch(() => ({})) as {
        files?: Array<{ id: string; name: string; type: string; size: number; downloadUrl: string }>;
        error?: string;
      };
      if (!response.ok || !payload.files || payload.files.length !== files.length) {
        throw new Error(payload.error || "The files could not be stored.");
      }
      uploadedIds = payload.files.map((file) => file.id);
      const loaded = await Promise.all(payload.files.map(async (stored, index) => {
        const originalFile = files[index];
        if (!originalFile) throw new Error("The uploaded file list could not be reconciled.");
        return {
          ...stored,
          contentType: stored.type,
          content: isComposerTextFile(originalFile.name) ? await originalFile.text() : "",
        };
      }));
      const combined = [...attachmentsRef.current, ...loaded];
      const combinedText = combined.filter((file) => Boolean(file.content));
      const combinedError = validateComposerFiles(combinedText.map(({ name, size }) => ({ name, size })));
      if (combinedError) throw new Error(combinedError);
      replaceAttachments(combined);
    } catch (cause) {
      if (uploadedIds.length) {
        await Promise.all(uploadedIds.map((id) => fetch(`/api/agent/files/${id}`, { method: "DELETE" }).catch(() => undefined)));
      }
      setAttachmentError(cause instanceof Error ? cause.message : "One or more files could not be stored.");
    } finally {
      uploadingRef.current = false;
      setUploading(false);
    }
  }

  async function removeAttachment(file: ComposerAttachment) {
    replaceAttachments(attachmentsRef.current.filter((item) => item.id !== file.id));
    await fetch(`/api/agent/files/${file.id}`, { method: "DELETE" }).catch(() => undefined);
  }

  async function submit() {
    if (busy || uploading) return;
    const content = buildPromptWithAttachments(value, attachmentsRef.current);
    if (!content.trim()) return;
    setAttachmentError(null);
    setActiveMenu(null);
    const accepted = await onSubmit(content, attachmentsRef.current);
    if (accepted) replaceAttachments([]);
  }

  return <form className={"ox-chat-composer" + (running ? " is-running" : "") + (busy ? " is-busy" : "") + (uploading ? " is-uploading" : "")} aria-busy={busy || uploading} onSubmit={(event) => { event.preventDefault(); submit(); }}>
    {activeMenu && suggestions.length > 0 && <div className="ox-chat-composer-suggestions" role="listbox" aria-label={activeMenu === "commands" ? "Prompt commands" : "Conversation references"}>
      <div className="ox-chat-composer-suggestions-heading">{activeMenu === "commands" ? <Command size={13} /> : <AtSign size={13} />}
        {activeMenu === "commands" ? "Commands" : "Reference a conversation"}</div>
      {suggestions.map((item, index) => {
        const label = activeMenu === "commands" ? (item as ComposerCommand).name : (item as ConversationReference).title;
        const description = activeMenu === "commands" ? (item as ComposerCommand).description : `Conversation #${(item as ConversationReference).id}`;
        return <button key={activeMenu === "commands" ? (item as ComposerCommand).value : (item as ConversationReference).id}
          type="button" role="option" aria-selected={index === activeIndex}
          className={"ox-chat-composer-suggestion" + (index === activeIndex ? " is-active" : "")}
          onMouseDown={(event) => event.preventDefault()} onClick={() => chooseSuggestion(index)}>
          <span>{label}</span><small>{description}</small>
        </button>;
      })}
    </div>}
    <Textarea ref={textareaRef} aria-label="Message OX" aria-describedby={keyboardHintId} aria-autocomplete="list"
      aria-expanded={Boolean(activeMenu && suggestions.length)} value={value}
      onChange={(event) => { onChange(event.target.value); updateMenu(event.target.value, event.target.selectionStart); }}
      onClick={(event) => updateMenu(event.currentTarget.value, event.currentTarget.selectionStart)}
      onInput={resizeTextarea}
      onKeyDown={(event) => {
        if (activeMenu && suggestions.length > 0) {
          if (event.key === "ArrowDown") { event.preventDefault(); setActiveIndex((current) => (current + 1) % suggestions.length); return; }
          if (event.key === "ArrowUp") { event.preventDefault(); setActiveIndex((current) => (current - 1 + suggestions.length) % suggestions.length); return; }
          if (event.key === "Escape") { event.preventDefault(); setActiveMenu(null); return; }
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault(); chooseSuggestion(activeIndex); return;
          }
        }
        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
          event.preventDefault(); submit();
        }
      }}
      placeholder="Ask OX to investigate, compare, plan or create…" rows={1} maxLength={20000} disabled={busy || uploading} />
    {attachments.length > 0 && <div className="ox-chat-attachments" aria-label="Attached files">
      {attachments.map((file, index) => <span className="ox-chat-attachment" key={`${file.name}:${index}`}><FileText size={13} />{file.name}
        <button type="button" aria-label={`Remove ${file.name}`} onClick={() => void removeAttachment(file)}><X size={12} /></button>
      </span>)}
    </div>}
    {attachmentError && <p className="ox-chat-attachment-error" role="alert">{attachmentError}</p>}
    <div className="ox-chat-composer-footer" role="group" aria-label="Composer actions">
      <div className="ox-chat-composer-tools">
        <ChatComposerMenu onFilesSelected={(files) => void addFiles(files)} />
        <span id={keyboardHintId}><kbd>/</kbd> commands · <kbd>@</kbd> conversations · Shift + Enter for a new line</span>
      </div>
      {running && onStop
        ? <Button type="button" variant="outline" onClick={onStop} disabled={stopping} aria-label="Stop current run">
            <CircleStop size={15} /> {stopping ? "Stopping…" : "Stop"}
          </Button>
        : <Button type="submit" aria-label="Send message" disabled={!value.trim() && attachments.length === 0 || busy || uploading}>
            {uploading ? "Uploading…" : busy ? "Sending…" : "Send"} <Send size={15} />
          </Button>}
    </div>
  </form>;
}
