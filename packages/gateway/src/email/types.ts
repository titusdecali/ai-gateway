export interface EmailMessage { from: string; to: string[]; subject: string; text: string; html: string }
/** Sends one email. Throws EmailError on any failure. */
export interface EmailSender { name: string; send(m: EmailMessage): Promise<void> }
/** `message` is safe to store: an HTTP status or an error name. Never a response body or a credential. */
export class EmailError extends Error { constructor(message: string) { super(message); this.name = 'EmailError' } }
