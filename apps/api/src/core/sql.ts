/**
 * Escapes LIKE/ILIKE wildcards so user input matches literally:
 * searching for "50%" must not mean "starts with 50". Postgres' default escape char is "\".
 */
export const escapeLike = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);
