import {
  AiChatMessage,
  AppEvents,
} from '../core/events/AppEvents';
import { EventBus } from '../core/events/EventBus';

const QUICK_SUGGESTIONS: ReadonlyArray<string> = [
  'Faça um resumo geral da operação e dos itinerários salvos',
  'Quais lojas têm recebimento antes das 06:00?',
  'Abra o último itinerário salvo na matriz de rotas',
  'Otimize todas as rotas da matriz atual',
];

export class AiChatView {
  private readonly container: HTMLElement;
  private messages: ReadonlyArray<AiChatMessage> = [];
  private isSending = false;
  private providerLabel = 'Gemini';

  constructor(
    containerId: string,
    private readonly eventBus: EventBus<AppEvents>
  ) {
    const element = document.getElementById(containerId);
    if (!element) {
      throw new Error(`Container #${containerId} not found`);
    }
    this.container = element;
    this.renderShell();
    this.bindEvents();
    this.registerBusListeners();
  }

  private registerBusListeners(): void {
    this.eventBus.on('chat:visibility-changed', ({ isOpen }) => {
      this.container.classList.toggle('is-hidden', !isOpen);
      if (isOpen) {
        this.scrollToBottom();
        window.setTimeout(() => {
          const input = document.getElementById(
            'ai-chat-input'
          ) as HTMLTextAreaElement | null;
          input?.focus();
        }, 60);
      }
    });

    this.eventBus.on('chat:state-changed', ({ messages, isSending, providerLabel }) => {
      this.messages = messages;
      this.isSending = isSending;
      this.providerLabel = providerLabel;
      this.renderState();
    });
  }

  private renderShell(): void {
    this.container.innerHTML = `
      <header class="ai-chat-header">
        <div class="ai-chat-title-wrap">
          <div class="ai-chat-title-row">
            <span class="ai-chat-spark" aria-hidden="true">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
                <path d="M12 2L14.8 9.2L22 12L14.8 14.8L12 22L9.2 14.8L2 12L9.2 9.2L12 2Z"></path>
              </svg>
            </span>
            <h3>Assistente IA</h3>
          </div>
          <span id="ai-chat-provider-pill" class="ai-chat-provider-pill">Gemini</span>
        </div>
        <div class="ai-chat-header-actions">
          <button
            type="button"
            id="ai-chat-clear-btn"
            class="ai-chat-icon-btn"
            title="Nova conversa"
            aria-label="Nova conversa"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="3 6 5 6 21 6"></polyline>
              <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
              <path d="M10 11v6"></path>
              <path d="M14 11v6"></path>
              <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path>
            </svg>
          </button>
          <button
            type="button"
            id="ai-chat-close-btn"
            class="ai-chat-icon-btn"
            title="Fechar chat"
            aria-label="Fechar chat"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <line x1="18" y1="6" x2="6" y2="18"></line>
              <line x1="6" y1="6" x2="18" y2="18"></line>
            </svg>
          </button>
        </div>
      </header>

      <div id="ai-chat-messages" class="ai-chat-messages"></div>

      <form id="ai-chat-form" class="ai-chat-composer">
        <textarea
          id="ai-chat-input"
          class="ai-chat-input"
          rows="1"
          placeholder="Pergunte ou peça uma ação no Rumo..."
        ></textarea>
        <button
          type="submit"
          id="ai-chat-send-btn"
          class="ai-chat-send-btn"
          title="Enviar mensagem"
          aria-label="Enviar mensagem"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="22" y1="2" x2="11" y2="13"></line>
            <polygon points="22 2 15 22 11 13 2 9 22 2"></polygon>
          </svg>
        </button>
      </form>
    `;
  }

  private bindEvents(): void {
    document
      .getElementById('ai-chat-close-btn')
      ?.addEventListener('click', () => {
        this.eventBus.emit('chat:close-requested', undefined);
      });

    document
      .getElementById('ai-chat-clear-btn')
      ?.addEventListener('click', () => {
        this.eventBus.emit('chat:clear-requested', undefined);
      });

    const form = document.getElementById('ai-chat-form') as HTMLFormElement | null;
    const input = document.getElementById(
      'ai-chat-input'
    ) as HTMLTextAreaElement | null;

    const submitText = (): void => {
      if (!input || this.isSending) return;
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      this.autoResizeInput(input);
      this.eventBus.emit('chat:send-requested', { text });
    };

    form?.addEventListener('submit', (event) => {
      event.preventDefault();
      submitText();
    });

    input?.addEventListener('input', () => {
      this.autoResizeInput(input);
    });

    input?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        submitText();
      }
    });
  }

  private renderState(): void {
    const providerEl = document.getElementById('ai-chat-provider-pill');
    if (providerEl) {
      providerEl.textContent = this.providerLabel;
      providerEl.title = `IA ativa: ${this.providerLabel}`;
    }

    const sendBtn = document.getElementById(
      'ai-chat-send-btn'
    ) as HTMLButtonElement | null;
    if (sendBtn) {
      sendBtn.disabled = this.isSending;
    }

    const listEl = document.getElementById('ai-chat-messages');
    if (!listEl) return;

    if (this.messages.length === 0 && !this.isSending) {
      listEl.innerHTML = this.renderEmptyState();
      listEl
        .querySelectorAll<HTMLButtonElement>('[data-chat-suggestion]')
        .forEach((btn) => {
          btn.addEventListener('click', () => {
            const text = btn.dataset.chatSuggestion;
            if (text) {
              this.eventBus.emit('chat:send-requested', { text });
            }
          });
        });
      return;
    }

    const bubblesHtml = this.messages
      .map((msg) => this.renderMessage(msg))
      .join('');
    const typingHtml = this.isSending
      ? `
        <div class="ai-chat-msg is-assistant">
          <div class="ai-chat-bubble ai-chat-typing">
            <span></span><span></span><span></span>
          </div>
        </div>`
      : '';

    listEl.innerHTML = bubblesHtml + typingHtml;
    this.scrollToBottom();
  }

  private renderEmptyState(): string {
    const chips = QUICK_SUGGESTIONS.map(
      (text) => `
        <button
          type="button"
          class="ai-chat-suggestion"
          data-chat-suggestion="${this.escapeHtml(text)}"
        >
          ${this.escapeHtml(text)}
        </button>`
    ).join('');

    return `
      <div class="ai-chat-empty">
        <div class="ai-chat-empty-icon" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
            <path d="M12 2L14.8 9.2L22 12L14.8 14.8L12 22L9.2 14.8L2 12L9.2 9.2L12 2Z"></path>
          </svg>
        </div>
        <h4>Como posso ajudar?</h4>
        <p>Tenho acesso às lojas, motoristas, itinerários, configurações e posso executar ações direto no app.</p>
        <div class="ai-chat-suggestions">${chips}</div>
      </div>
    `;
  }

  private renderMessage(msg: AiChatMessage): string {
    const roleClass = msg.role === 'user' ? 'is-user' : 'is-assistant';
    const errorClass = msg.isError ? 'is-error' : '';
    const actionsHtml =
      msg.actions && msg.actions.length > 0
        ? `
          <div class="ai-chat-actions-log">
            ${msg.actions
              .map(
                (act) => `
                  <span class="ai-chat-action-chip ${act.ok ? 'is-ok' : 'is-fail'}">
                    ${act.ok ? '✓' : '!'} ${this.escapeHtml(act.summary)}
                  </span>`
              )
              .join('')}
          </div>`
        : '';

    const metaText =
      msg.role === 'assistant' && msg.providerLabel
        ? `${this.escapeHtml(msg.providerLabel)} · ${msg.timestamp}`
        : msg.timestamp;

    return `
      <div class="ai-chat-msg ${roleClass}">
        <div class="ai-chat-bubble ${errorClass}">
          <div class="ai-chat-text">${this.formatMessageHtml(msg.content)}</div>
          ${actionsHtml}
        </div>
        <span class="ai-chat-meta">${metaText}</span>
      </div>
    `;
  }

  private formatMessageHtml(text: string): string {
    const escaped = this.escapeHtml(text);
    const withBold = escaped.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    const withCode = withBold.replace(/`([^`]+)`/g, '<code>$1</code>');
    return withCode.replace(/\n/g, '<br />');
  }

  private autoResizeInput(input: HTMLTextAreaElement): void {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 120)}px`;
  }

  private scrollToBottom(): void {
    const listEl = document.getElementById('ai-chat-messages');
    if (listEl) {
      listEl.scrollTop = listEl.scrollHeight;
    }
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}
