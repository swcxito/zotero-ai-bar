// SPDX-License-Identifier: AGPL-3.0-only
import {
  APICallError,
  InvalidPromptError,
  JSONParseError,
  LoadAPIKeyError,
  LoadSettingError,
  NoContentGeneratedError,
  NoObjectGeneratedError,
  NoOutputGeneratedError,
  RetryError,
  TypeValidationError,
  UnsupportedFunctionalityError,
} from 'ai';
import { isContextOverflowError } from '../contextCompaction';
export type LLMErrorKind =
  | 'aborted'
  | 'timeout'
  | 'auth'
  | 'rate-limit'
  | 'context-overflow'
  | 'response-format-unsupported'
  | 'empty-output'
  | 'invalid-format'
  | 'api-error'
  | 'unknown';

export interface ClassifiedLLMError {
  kind: LLMErrorKind;
  statusCode?: number;
  retryable: boolean;
  message: string;
}

export function redactSensitiveErrorText(value: string): string {
  return value
    .replace(/Bearer\s+[^\s"']+/gi, 'Bearer [redacted]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{20,}|ya29\.[\w.-]+)\b/g, '[redacted]')
    .replace(/([?&](?:api[_-]?key|access[_-]?token|token|password|secret|key)=)[^&\s"']+/gi, '$1[redacted]')
    .replace(
      /((?:api[_-]?key|x-api-key|authorization|access[_-]?token|refresh[_-]?token|(?:^|\s)token|password|secret)\s*[:=]\s*)[^\s,;}"']+/gi,
      '$1[redacted]'
    );
}

function unwrapRetryError(error: unknown): unknown {
  if (RetryError.isInstance(error)) {
    const inner = error.lastError ?? error.errors?.[error.errors.length - 1];
    if (inner !== undefined) return inner;
  }
  const err = error as any;
  if (err?.name === 'AI_RetryError') {
    const inner = err.lastError ?? (Array.isArray(err.errors) ? err.errors[err.errors.length - 1] : undefined);
    if (inner !== undefined) return inner;
  }
  return error;
}

export function isJsonResponseFormatCompatibilityError(error: unknown): boolean {
  const unwrapped = unwrapRetryError(error);
  if (UnsupportedFunctionalityError.isInstance(unwrapped)) {
    const functionality = String(unwrapped.functionality ?? '').toLowerCase();
    const message = String(unwrapped.message ?? '').toLowerCase();
    if (functionality.includes('response') || functionality.includes('json') || message.includes('response_format') || message.includes('json')) {
      return true;
    }
  }
  const statusCode = APICallError.isInstance(unwrapped) ? unwrapped.statusCode : (unwrapped as any)?.statusCode;
  if (typeof statusCode === 'number' && statusCode !== 400 && statusCode !== 422) {
    return false;
  }
  const textParts = [
    buildErrorMessage(unwrapped),
    APICallError.isInstance(unwrapped) && typeof unwrapped.responseBody === 'string' ? unwrapped.responseBody : '',
  ];
  const message = textParts.join(' ').toLowerCase();
  const mentionsJsonMode =
    message.includes('response_format') ||
    message.includes('json_object') ||
    message.includes('json_schema') ||
    message.includes('structured_output');
  const incompatible =
    message.includes('not supported') ||
    message.includes('unsupported') ||
    message.includes('unavailable') ||
    message.includes('not available') ||
    message.includes('not valid') ||
    message.includes('invalid schema for response_format') ||
    message.includes('invalidparameter') ||
    message.includes("must contain the word 'json'");
  return mentionsJsonMode && incompatible;
}

/** onAbort carries the original DOMException. Replayed SDK chunks only carry its serialized reason. */
export function sdkTimeoutError(reason: unknown): Error | undefined {
  if (reason && typeof reason === 'object' && 'name' in reason && reason.name === 'TimeoutError') return reason as Error;
  if (typeof reason === 'string' && reason.startsWith('TimeoutError:')) {
    return new DOMException(reason.slice('TimeoutError:'.length).trim(), 'TimeoutError');
  }
}

export function classifyLLMError(error: unknown, abortSignal?: AbortSignal): ClassifiedLLMError {
  const unwrapped = unwrapRetryError(error);
  const err = unwrapped as any;
  const name = String(err?.name ?? '');
  const message = buildErrorMessage(unwrapped);

  // User cancellation is distinct from SDK stream/tool TimeoutError.
  if (name === 'TimeoutError') {
    return { kind: 'timeout', retryable: true, message };
  }
  if (abortSignal?.aborted || name === 'AbortError' || name === 'AI_AbortError') {
    return { kind: 'aborted', retryable: false, message };
  }
  if (LoadAPIKeyError.isInstance(unwrapped) || LoadSettingError.isInstance(unwrapped)) {
    return { kind: 'auth', retryable: false, message };
  }
  if (isJsonResponseFormatCompatibilityError(unwrapped)) {
    return { kind: 'response-format-unsupported', statusCode: err?.statusCode, retryable: false, message };
  }
  if (isContextOverflowError(unwrapped)) {
    return { kind: 'context-overflow', statusCode: err?.statusCode, retryable: false, message };
  }
  if (APICallError.isInstance(unwrapped) || typeof err?.statusCode === 'number') {
    const statusCode = APICallError.isInstance(unwrapped) ? unwrapped.statusCode : err.statusCode;
    if (statusCode === 401 || statusCode === 403) {
      return { kind: 'auth', statusCode, retryable: false, message };
    }
    if (statusCode === 429) {
      return { kind: 'rate-limit', statusCode, retryable: true, message };
    }
    return {
      kind: 'api-error',
      statusCode,
      retryable: APICallError.isInstance(unwrapped) ? unwrapped.isRetryable : statusCode >= 500,
      message,
    };
  }
  if (NoOutputGeneratedError.isInstance(unwrapped) || NoContentGeneratedError.isInstance(unwrapped)) {
    return { kind: 'empty-output', retryable: false, message };
  }
  if (NoObjectGeneratedError.isInstance(unwrapped) || TypeValidationError.isInstance(unwrapped) || JSONParseError.isInstance(unwrapped)) {
    return { kind: 'invalid-format', retryable: false, message };
  }
  if (InvalidPromptError.isInstance(unwrapped) || UnsupportedFunctionalityError.isInstance(unwrapped)) {
    return { kind: 'api-error', retryable: false, message };
  }
  return { kind: 'unknown', retryable: false, message };
}

export function buildErrorMessage(error: unknown): string {
  const unwrapped = unwrapRetryError(error);
  const err = unwrapped as any;
  let message: string;
  if (typeof err?.message === 'string' && err.message) {
    const label = err.name && err.name !== 'Error' ? err.name : '';
    message = label ? `${label}: ${err.message}` : err.message;
  } else if (typeof unwrapped === 'object' && unwrapped !== null) {
    try {
      message = JSON.stringify(unwrapped);
    } catch {
      message = String(unwrapped);
    }
  } else {
    message = String(unwrapped);
  }
  if (typeof err?.statusCode === 'number') {
    message = `[HTTP ${err.statusCode}] ${message}`;
  }
  return redactSensitiveErrorText(message);
}
