import { resourceDocumentName } from '../../../resources/domain/resource-document-name.js';
import { env } from '../../../../shared/config/env.js';
import { logger } from '../../../../shared/config/logger.js';
import { ValidationAppError } from '../../../../shared/domain/errors/app-error.js';

export type SendMetaWhatsAppMessageInput = {
  to: string;
  body?: string;
  mediaUrl?: string | null;
  fileName?: string;
};

export type SendMetaWhatsAppMessageResult = {
  messageId: string | null;
  status: 'ACCEPTED';
};

export function normalizeWhatsAppPhoneNumber(value: string): string {
  const normalized = value.replace(/\D/g, '');
  if (normalized.length < 8 || normalized.length > 15) {
    throw new ValidationAppError('Invalid WhatsApp phone number');
  }
  return normalized;
}

export class MetaTemplateRequestError extends Error {
  constructor(public readonly transient: boolean, public readonly providerCode?: number) {
    super(`Meta rechazó el aviso${providerCode ? ` (código ${providerCode})` : ''}.`);
  }
}

export class MetaWhatsAppClient {
  async sendTemplate(params: { to: string; name: string; language: string; prospect: string; details: string; deliveryId: string }): Promise<{ messageId: string | null; waId: string | null }> {
    const response = await fetch(`https://graph.facebook.com/${env.WHATSAPP_META_GRAPH_API_VERSION}/${env.WHATSAPP_META_PHONE_NUMBER_ID}/messages`, {
      method: 'POST', headers: { Authorization: `Bearer ${env.WHATSAPP_META_ACCESS_TOKEN}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(20_000),
      body: JSON.stringify({ messaging_product: 'whatsapp', to: normalizeWhatsAppPhoneNumber(params.to), type: 'template',
        biz_opaque_callback_data: `internal-notification:${params.deliveryId}`,
        template: { name: params.name, language: { code: params.language }, components: [{ type: 'body', parameters: [
          { type: 'text', text: params.prospect }, { type: 'text', text: params.details },
        ] }] } }),
    });
    const json = await response.json() as { error?: { code?: number; is_transient?: boolean }; messages?: { id?: string }[]; contacts?: { wa_id?: string }[] };
    if (!response.ok) {
      const code = json.error?.code;
      throw new MetaTemplateRequestError(response.status === 429 || response.status >= 500 || json.error?.is_transient === true
        || [4, 80007, 130429, 131000, 131016, 131048, 131056].includes(code ?? 0), code);
    }
    return { messageId: json.messages?.[0]?.id ?? null, waId: json.contacts?.[0]?.wa_id ?? null };
  }

  async getTemplates(name: string): Promise<unknown[]> {
    if (!env.WHATSAPP_META_WABA_ID) throw new ValidationAppError('Configura WHATSAPP_META_WABA_ID en el servidor para verificar las plantillas.');
    const url = new URL(`https://graph.facebook.com/${env.WHATSAPP_META_GRAPH_API_VERSION}/${env.WHATSAPP_META_WABA_ID}/message_templates`);
    url.searchParams.set('name', name);
    url.searchParams.set('fields', 'name,status,language,components,parameter_format');
    url.searchParams.set('limit', '100');
    const response = await fetch(url, { headers: { Authorization: `Bearer ${env.WHATSAPP_META_ACCESS_TOKEN}` }, signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new ValidationAppError('No se pudieron verificar las plantillas en Meta. Revisa el WABA y sus permisos.');
    const json = await response.json() as { data?: unknown[] };
    return json.data ?? [];
  }

  async sendMessage(params: SendMetaWhatsAppMessageInput): Promise<SendMetaWhatsAppMessageResult> {
    const body = params.body?.trim();
    const mediaUrl = params.mediaUrl?.trim();
    if (!body && (!mediaUrl || !/^https?:\/\//i.test(mediaUrl))) {
      throw new ValidationAppError('Meta WhatsApp message requires text or a public document URL');
    }

    const filename = mediaUrl ? resourceDocumentName(null, params.fileName) : undefined;
    const payload = mediaUrl
      ? {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: normalizeWhatsAppPhoneNumber(params.to),
          type: 'document',
          document: {
            link: mediaUrl,
            ...(filename ? { filename } : {}),
          },
        }
      : {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: normalizeWhatsAppPhoneNumber(params.to),
          type: 'text',
          text: { preview_url: false, body },
        };

    const endpoint = `https://graph.facebook.com/${env.WHATSAPP_META_GRAPH_API_VERSION}/${env.WHATSAPP_META_PHONE_NUMBER_ID}/messages`;
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.WHATSAPP_META_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;

    if (!response.ok) {
      logger.error({ status: response.status, body: json }, 'meta whatsapp outbound request failed');
      throw new ValidationAppError('Meta WhatsApp outbound request failed', {
        status: response.status,
        response: json,
      });
    }

    const messages = Array.isArray(json.messages) ? json.messages : [];
    const firstMessage = messages[0] && typeof messages[0] === 'object' ? (messages[0] as Record<string, unknown>) : null;
    return {
      messageId: typeof firstMessage?.id === 'string' ? firstMessage.id : null,
      status: 'ACCEPTED',
    };
  }
}
