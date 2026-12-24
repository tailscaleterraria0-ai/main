import { siAnthropic, siClaude, siDeepseek, siGooglegemini, siHuggingface, siKimi, siMetaai, siMistralai, siOllama, siOpenrouter, siPerplexity, siQwen } from 'simple-icons'
import openaiLogo from '../assets/openai.svg'

type Brand = { key: string; title: string; color: string; path?: string }
const brands: Record<string, Brand> = {
  openai: { key: 'openai', title: 'OpenAI', color: '#f4f4f5' },
  anthropic: { key: 'anthropic', title: 'Anthropic', color: `#${siAnthropic.hex}`, path: siAnthropic.path },
  claude: { key: 'claude', title: 'Claude', color: `#${siClaude.hex}`, path: siClaude.path },
  deepseek: { key: 'deepseek', title: 'DeepSeek', color: `#${siDeepseek.hex}`, path: siDeepseek.path },
  gemini: { key: 'gemini', title: 'Google Gemini', color: `#${siGooglegemini.hex}`, path: siGooglegemini.path },
  google: { key: 'gemini', title: 'Google', color: `#${siGooglegemini.hex}`, path: siGooglegemini.path },
  mistral: { key: 'mistral', title: 'Mistral AI', color: `#${siMistralai.hex}`, path: siMistralai.path },
  codestral: { key: 'mistral', title: 'Mistral AI', color: `#${siMistralai.hex}`, path: siMistralai.path },
  llama: { key: 'meta', title: 'Meta AI', color: `#${siMetaai.hex}`, path: siMetaai.path },
  meta: { key: 'meta', title: 'Meta AI', color: `#${siMetaai.hex}`, path: siMetaai.path },
  ollama: { key: 'ollama', title: 'Ollama', color: '#f4f4f5', path: siOllama.path },
  openrouter: { key: 'openrouter', title: 'OpenRouter', color: `#${siOpenrouter.hex}`, path: siOpenrouter.path },
  qwen: { key: 'qwen', title: 'Qwen', color: `#${siQwen.hex}`, path: siQwen.path },
  kimi: { key: 'kimi', title: 'Kimi', color: `#${siKimi.hex}`, path: siKimi.path },
  moonshot: { key: 'kimi', title: 'Moonshot AI', color: '#f4f4f5', path: siKimi.path },
  perplexity: { key: 'perplexity', title: 'Perplexity', color: `#${siPerplexity.hex}`, path: siPerplexity.path },
  huggingface: { key: 'huggingface', title: 'Hugging Face', color: `#${siHuggingface.hex}`, path: siHuggingface.path },
}

export function getModelBrand(model = ''): Brand {
  const value = model.toLowerCase()
  if (value.includes('gpt') || value.includes('o1') || value.includes('o3') || value.includes('o4') || value.includes('openai')) return brands.openai
  const found = Object.keys(brands).find((key) => value.includes(key))
  return found ? brands[found] : { key: 'generic', title: 'AI model', color: '#a1a1aa' }
}

export default function ModelIcon({ model, size = 17 }: { model?: string; size?: number }) {
  const brand = getModelBrand(model)
  if (brand.key === 'openai') return <span className="modelIcon modelIconOpenai" title={brand.title} style={{ width: size, height: size }}><img src={openaiLogo} alt="" /></span>
  if (brand.path) return <span className={`modelIcon modelIcon-${brand.key}`} title={brand.title} style={{ width: size, height: size, color: brand.color }}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={brand.path} fill="currentColor" /></svg></span>
  return <span className="modelIcon modelIconGeneric" title={brand.title} style={{ width: size, height: size }}>AI</span>
}
