import type { TradingBridge } from './types.js';
import { CoreError, safeError } from './errors.js';
export async function dispatch(service: TradingBridge, request: any): Promise<any> {
  const { method, args } = request ?? {};
  if (!Array.isArray(args) || args.length > 1) throw new CoreError('INVALID_INPUT');
  switch (method) {
    case 'view': return service.view();
    case 'validate': return service.validate(args[0]);
    case 'save': return service.save(args[0]);
    case 'cancel': return service.cancel();
    case 'disconnect': return service.disconnect(args[0]);
    case 'refresh': return service.refresh(args[0],request.source==='manual'?'manual':'timer');
    case 'appearance': return service.appearance(args[0]);
    default: throw new CoreError('INVALID_INPUT');
  }
}
export async function respond(service: TradingBridge, request: any): Promise<any> {
  const id = typeof request?.id === 'string' && /^[a-f0-9-]{36}$/.test(request.id) ? request.id : undefined;
  if (!id) return { id: '', error: safeError(new CoreError('INVALID_INPUT')) };
  try { return { id, result: await dispatch(service, request) }; }
  catch (error) { return { id, error: safeError(error) }; }
}
