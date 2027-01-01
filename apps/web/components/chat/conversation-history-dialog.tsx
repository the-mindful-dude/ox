"use client";
import { History, MessageSquareText, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
export type ChatConversationSummary = { id: number; title: string; status: "active" | "archived"; lastMessageAt: string | null };
export function ConversationHistoryDialog({ conversations, selectedId, onSelect, onNew, hasMore, loadingMore, onLoadMore }: {
  conversations: ChatConversationSummary[]; selectedId: number | null; onSelect: (id: number) => void; onNew: () => void;
  hasMore: boolean; loadingMore: boolean; onLoadMore: () => void;
}) {
  return <Dialog>
    <DialogTrigger asChild><Button variant="outline" size="sm" className="ox-chat-history-trigger"><History size={15} /> History</Button></DialogTrigger>
    <DialogContent className="ox-chat-history-dialog">
      <DialogHeader><DialogTitle>Conversations</DialogTitle><DialogDescription>Continue a previous conversation or start a new one.</DialogDescription></DialogHeader>
      <div className="ox-chat-history-actions"><Button onClick={onNew}><Plus size={15} /> New conversation</Button></div>
      <ScrollArea className="ox-chat-history-scroll">
        {conversations.length ? conversations.map((conversation) => <Button key={conversation.id} variant="ghost"
          className={"ox-chat-history-item" + (conversation.id === selectedId ? " is-active" : "")} onClick={() => onSelect(conversation.id)}>
          <MessageSquareText size={15} /><span><strong>{conversation.title}</strong>
            <small>{conversation.lastMessageAt ? new Date(conversation.lastMessageAt).toLocaleString() : "No messages yet"}</small></span>
        </Button>) : <p className="ox-chat-history-empty">Your conversations will appear here.</p>}
        {hasMore && <Button variant="outline" className="ox-chat-history-load-more" disabled={loadingMore} onClick={onLoadMore}>
          {loadingMore ? "Loading older conversations…" : "Load older conversations"}
        </Button>}
      </ScrollArea>
    </DialogContent>
  </Dialog>;
}
