export function validateEnvironment(input: Record<string, unknown>) {
  function port(name: string, fallback: number): number {
    const value = input[name] ?? fallback;
    if (!/^\d+$/.test(String(value))) {
      throw new Error(`${name} must be an integer between 1 and 65535`);
    }
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      throw new Error(`${name} must be an integer between 1 and 65535`);
    }
    return parsed;
  }

  function required(name: string): string {
    const value = input[name];
    if (typeof value !== 'string' || !value.trim()) {
      throw new Error(`${name} is required`);
    }
    return value;
  }

  const nodeEnv = input.NODE_ENV ?? 'development';
  if (!['development', 'test', 'production'].includes(String(nodeEnv))) {
    throw new Error('NODE_ENV must be development, test, or production');
  }

  return {
    NODE_ENV: String(nodeEnv),
    PORT: port('PORT', 3000),
    DB_HOST: required('DB_HOST'),
    DB_PORT: port('DB_PORT', 5432),
    DB_NAME: required('DB_NAME'),
    DB_USER: required('DB_USER'),
    DB_PASSWORD: required('DB_PASSWORD'),
  };
}

export type Environment = ReturnType<typeof validateEnvironment>;
