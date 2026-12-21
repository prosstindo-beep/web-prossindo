export function buildMemberEditUpdate(
  role: string,
  current: { name?: string; username?: string; email?: string },
  next: { name?: string; username?: string; email?: string }
): {
  update?: Record<string, unknown>;
  identityChanged?: boolean;
  error?: string;
};
