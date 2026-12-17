import { Subject } from 'rxjs';
import type { Message } from '../domain/delivery.js';

export class SimulatedProvider {
  private readonly inbox = new Subject<Message>();
  readonly messages = this.inbox.asObservable();

  send(message: Message): boolean {
    this.inbox.next(message);
    return true;
  }
}
