export type EventHandler<TPayload> = (payload: TPayload) => void;
export type Unsubscribe = () => void;

export class EventBus<TEvents extends Record<string, unknown>> {
  private readonly listeners = new Map<keyof TEvents, Set<EventHandler<unknown>>>();

  public on<K extends keyof TEvents>(
    eventName: K,
    handler: EventHandler<TEvents[K]>
  ): Unsubscribe {
    const handlers = this.getOrCreateHandlers(eventName);
    handlers.add(handler as EventHandler<unknown>);

    return () => this.off(eventName, handler);
  }

  public off<K extends keyof TEvents>(
    eventName: K,
    handler: EventHandler<TEvents[K]>
  ): void {
    this.listeners.get(eventName)?.delete(handler as EventHandler<unknown>);
  }

  public emit<K extends keyof TEvents>(eventName: K, payload: TEvents[K]): void {
    const handlers = this.listeners.get(eventName);
    if (!handlers) return;

    handlers.forEach((handler) => handler(payload));
  }

  private getOrCreateHandlers<K extends keyof TEvents>(
    eventName: K
  ): Set<EventHandler<unknown>> {
    let handlers = this.listeners.get(eventName);
    if (!handlers) {
      handlers = new Set<EventHandler<unknown>>();
      this.listeners.set(eventName, handlers);
    }
    return handlers;
  }
}
