import type { LanguageModel } from 'ai';
import { settingsFile } from '../config.ts';
import { UserError } from '../core/errors.ts';

type Env = Record<string, string | undefined>;

interface Provider {
  /** The setting that this provider can't work without. */
  needs?: string;
  load(model: string, env: Env): Promise<LanguageModel>;
}

const compatible = async (name: string, model: string, baseURL: string, apiKey?: string) => {
  const { createOpenAICompatible } = await import('@ai-sdk/openai-compatible');
  return createOpenAICompatible({ name, baseURL, apiKey })(model);
};

/** Each package is only loaded when its provider is chosen. */
const PROVIDERS: Record<string, Provider> = {
  anthropic: {
    needs: 'ANTHROPIC_API_KEY',
    load: async (model) => (await import('@ai-sdk/anthropic')).anthropic(model),
  },
  openai: {
    needs: 'OPENAI_API_KEY',
    load: async (model) => (await import('@ai-sdk/openai')).openai(model),
  },
  google: {
    needs: 'GOOGLE_GENERATIVE_AI_API_KEY',
    load: async (model) => (await import('@ai-sdk/google')).google(model),
  },
  ollama: {
    load: (model, env) =>
      compatible('ollama', model, env.OLLAMA_BASE_URL || 'http://localhost:11434/v1'),
  },
  'openai-compatible': {
    needs: 'OPENAI_COMPATIBLE_BASE_URL',
    load: (model, env) =>
      compatible(
        'openai-compatible',
        model,
        env.OPENAI_COMPATIBLE_BASE_URL as string,
        env.OPENAI_COMPATIBLE_API_KEY || undefined,
      ),
  },
};

/** Turns "provider/model" into a model. The model's own name may contain slashes. */
export async function loadModel(
  name: string | undefined,
  env: Env = process.env,
): Promise<LanguageModel> {
  if (!name) {
    throw new UserError(
      `Choose a model first. For example, put this in ${settingsFile(env)}:\n\n` +
        '  JARVIS_MODEL=anthropic/claude-opus-5-6\n' +
        '  ANTHROPIC_API_KEY=your-key\n\n' +
        `The other providers are: ${Object.keys(PROVIDERS).slice(1).join(', ')}.`,
    );
  }
  const slash = name.indexOf('/');
  const provider = PROVIDERS[name.slice(0, slash)];
  const model = name.slice(slash + 1);
  if (!provider || !model) {
    throw new UserError(
      `JARVIS_MODEL is "${name}". Use provider/model, where the provider is one of: ` +
        `${Object.keys(PROVIDERS).join(', ')}.`,
    );
  }
  if (provider.needs && !env[provider.needs]) {
    throw new UserError(`To use ${name}, set ${provider.needs} in ${settingsFile(env)}.`);
  }
  return provider.load(model, env);
}
