import { z } from 'zod';

/**
 * Money travels as a DECIMAL STRING ("1250.50"), never a JSON number: a number like 0.1
 * is already a binary floating-point approximation before it reaches the server.
 * Matches the numeric(14,2) columns: up to 12 integer digits, up to 2 decimals.
 */
export const moneySchema = z
  .string()
  .regex(/^\d{1,12}(\.\d{1,2})?$/, 'must be a decimal string like "1250.50"');

/** Quantities: numeric(14,3), strictly positive (e.g. "2.5" kg). */
export const quantitySchema = z
  .string()
  .regex(/^\d{1,11}(\.\d{1,3})?$/, 'must be a decimal string like "2.5"')
  .refine((v) => Number(v) > 0, 'must be greater than 0');
