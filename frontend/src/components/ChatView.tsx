import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Send, Settings, Sparkles, Trash2 } from 'lucide-react';
import { apiFetch } from '../api';
import { ChatMessageItem } from '../types';

interface ChatViewProps {
  onOpenSettings: () => void;
  showToast: (msg: string) => void;
}

const QUICK_PROMPTS = [
  'Résume mes alertes urgentes',
  'Quelles sont les dernières notifs de mon téléphone ?',
  'Résume ma journée en 5 points',
  'Y a-t-il des connexions récentes sur mes apps ?',
];

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString('fr-FR', {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export function ChatView({ onOpenSettings, showToast }: ChatViewProps) {
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [aiEnabled, setAiEnabled] = useState(false);
  const [aiProvider, setAiProvider] = useState('');
  const [aiModel, setAiModel] = useState('');
  const [includeContext, setIncludeContext] = useState(true);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const endRef = useRef<HTMLDivElement | null>(null);

  const loadHistory = useCallback(async () => {
    try {
      const res = await apiFetch<{
        messages: ChatMessageItem[];
        ai_enabled: boolean;
        ai_provider: string;
        ai_model: string;
      }>('/api/chat');
      setMessages(res.messages || []);
      setAiEnabled(!!res.ai_enabled);
      setAiProvider(res.ai_provider || '');
      setAiModel(res.ai_model || '');
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  const sendMessage = async (textOverride?: string) => {
    const text = (textOverride ?? input).trim();
    if (!text || sending) return;
    setErrorMsg('');
    setSending(true);
    if (!textOverride) setInput('');

    // Optimistic user bubble
    const tempId = -Date.now();
    setMessages((prev) => [
      ...prev,
      {
        id: tempId,
        role: 'user',
        content: text,
        provider: '',
        model: '',
        created_at: new Date().toISOString(),
      },
    ]);

    try {
      const res = await apiFetch<{
        user_message: ChatMessageItem;
        assistant_message: ChatMessageItem;
      }>('/api/chat', {
        method: 'POST',
        body: JSON.stringify({
          message: text,
          include_context: includeContext,
        }),
      });
      setMessages((prev) => [
        ...prev.filter((m) => m.id !== tempId),
        res.user_message,
        res.assistant_message,
      ]);
      setAiEnabled(true);
    } catch (err: any) {
      setMessages((prev) => prev.filter((m) => m.id !== tempId));
      if (!textOverride) setInput(text);
      const msg = err?.message || 'Erreur de communication avec le LLM.';
      setErrorMsg(msg);
      showToast(msg);
    } finally {
      setSending(false);
    }
  };

  const clearChat = async () => {
    if (!window.confirm('Effacer tout l’historique de conversation avec Oussama IA ?')) return;
    try {
      await apiFetch('/api/chat', { method: 'DELETE' });
      setMessages([]);
      setErrorMsg('');
      showToast('Conversation effacée');
    } catch {
      showToast('Impossible d’effacer la conversation');
    }
  };

  return (
    <section className="card chat-shell">
      <div className="chat-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0 }}>
          <img src="/icon.png" alt="Oussama IA" className="chat-avatar" />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 800, fontSize: 15, display: 'flex', alignItems: 'center', gap: 7 }}>
              Oussama IA
              <span className={`pill ${aiEnabled ? 'success' : 'warning'}`} style={{ fontSize: 10.5, padding: '2px 8px' }}>
                <span className="dot" />
                {aiEnabled ? `${aiProvider} / ${aiModel}` : 'IA à sync'}
              </span>
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              Assistant privé Super-Admin · connecté à vos notifications
            </div>
          </div>
        </div>

        <div className="btn-row" style={{ gap: 6, flexShrink: 0 }}>
          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              fontSize: 11.5,
              color: 'var(--text-secondary)',
              cursor: 'pointer',
              padding: '4px 8px',
              borderRadius: 8,
              border: '1px solid var(--border)',
            }}
            title="Inclure vos dernières notifications apps & téléphone dans le contexte"
          >
            <input
              type="checkbox"
              checked={includeContext}
              onChange={(e) => setIncludeContext(e.target.checked)}
            />
            Contexte
          </label>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 34, height: 34 }}
            onClick={clearChat}
            title="Nouvelle conversation"
          >
            <Trash2 size={15} />
          </button>
        </div>
      </div>

      <div className="chat-messages">
        {loading ? (
          <div className="empty-state">Chargement…</div>
        ) : messages.length === 0 ? (
          <div className="empty-state" style={{ margin: 'auto' }}>
            <img
              src="/icon.png"
              alt="Oussama IA"
              style={{
                width: 68,
                height: 68,
                borderRadius: '50%',
                objectFit: 'cover',
                border: '2px solid var(--accent)',
              }}
            />
            <div style={{ fontWeight: 800, fontSize: 17, color: 'var(--text)' }}>
              Salut Oussama !
            </div>
            <div style={{ fontSize: 13.5, maxWidth: 340 }}>
              Je suis ton assistant IA privé. Pose-moi une question sur tes alertes, ton téléphone,
              tes apps ou n’importe quel sujet.
            </div>
            {!aiEnabled && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ marginTop: 6 }}
                onClick={onOpenSettings}
              >
                <Settings size={14} /> Configurer la sync IA (`oussamma.tn`)
              </button>
            )}
          </div>
        ) : (
          messages.map((m) => (
            <div key={m.id} className={`chat-bubble-row ${m.role}`}>
              {m.role === 'assistant' && (
                <img src="/icon.png" alt="IA" className="chat-bubble-avatar" />
              )}
              <div>
                <div className={`chat-bubble ${m.role}`}>{m.content}</div>
                <div
                  className="chat-meta"
                  style={{ textAlign: m.role === 'user' ? 'right' : 'left' }}
                >
                  {formatTime(m.created_at)}
                  {m.role === 'assistant' && m.model ? ` · ${m.model}` : ''}
                </div>
              </div>
            </div>
          ))
        )}

        {sending && (
          <div className="chat-bubble-row assistant">
            <img src="/icon.png" alt="IA" className="chat-bubble-avatar" />
            <div className="chat-bubble assistant" style={{ opacity: 0.78 }}>
              <Sparkles size={13} style={{ marginRight: 6, verticalAlign: -2 }} />
              Réflexion en cours…
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="error-box" style={{ fontSize: 12.5 }}>
            {errorMsg}
          </div>
        )}

        <div ref={endRef} />
      </div>

      <div className="chat-quick-row">
        {QUICK_PROMPTS.map((q) => (
          <button
            key={q}
            type="button"
            className="btn btn-secondary btn-sm"
            style={{ fontSize: 11.5, padding: '5px 10px' }}
            disabled={sending}
            onClick={() => sendMessage(q)}
          >
            {q}
          </button>
        ))}
      </div>

      <form
        className="chat-composer"
        onSubmit={(e) => {
          e.preventDefault();
          sendMessage();
        }}
      >
        <textarea
          className="chat-input"
          rows={1}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              sendMessage();
            }
          }}
          placeholder="Écris à Oussama IA…"
          disabled={sending}
        />
        <button
          type="submit"
          className="btn btn-primary"
          style={{ height: 44, padding: '0 16px' }}
          disabled={sending || !input.trim()}
          aria-label="Envoyer"
        >
          <Send size={17} />
        </button>
      </form>
    </section>
  );
}
