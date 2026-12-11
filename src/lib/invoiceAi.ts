import type { Product, Unit } from '../types'
import { API_BASE, getSyncToken } from './sync'
import { normalizeSearch } from './utils'

export interface AiInvoiceItemRaw {
  code: string
  description: string
  qty: number
  unit: string
  unitCost: number
}

export interface ParsedInvoiceResult {
  supplierName: string
  invoiceFolio: string
  items: AiInvoiceItemRaw[]
}

export type MatchConfidence = 'exact' | 'suggested' | 'unmatched'

export interface InvoiceReviewRow {
  rowId: string
  raw: AiInvoiceItemRaw
  confidence: MatchConfidence
  matchedProductId?: string
  suggestedProductId?: string
  confirmed: boolean
  ignored: boolean
  saveCodeToProduct: boolean
  updateCost: boolean
  receivedQty: number
}

const VALID_UNITS = new Set<Unit>([
  'pieza',
  'litro',
  'medio',
  'cuarto',
  'galon',
  'cubeta',
  'kg',
  'metro',
  'bolsa',
  'caja',
])

export function normalizeAiUnit(rawUnit: string): Unit {
  const clean = normalizeSearch(rawUnit).replace(/[^a-z]/g, '')
  if (VALID_UNITS.has(clean as Unit)) return clean as Unit
  if (clean.includes('pza') || clean.includes('pz') || clean.includes('unid')) return 'pieza'
  if (clean.includes('lt') || clean.includes('lit')) return 'litro'
  if (clean.includes('gal')) return 'galon'
  if (clean.includes('cub')) return 'cubeta'
  if (clean.includes('kg') || clean.includes('kilo')) return 'kg'
  if (clean.includes('met') || clean === 'm') return 'metro'
  if (clean.includes('caj')) return 'caja'
  if (clean.includes('bol')) return 'bolsa'
  return 'pieza'
}

export function cleanCode(raw: string): string {
  return normalizeSearch(raw).replace(/[\s\-_/.]/g, '')
}

function tokenizeName(text: string): string[] {
  return normalizeSearch(text)
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2)
}

function nameSimilarity(a: string, b: string): number {
  const ta = new Set(tokenizeName(a))
  const tb = new Set(tokenizeName(b))
  if (ta.size === 0 || tb.size === 0) return 0
  let hits = 0
  for (const t of ta) {
    if (tb.has(t)) hits++
  }
  const union = new Set([...ta, ...tb]).size
  return union > 0 ? hits / union : 0
}

/**
 * Cruza los renglones extraídos por la IA contra el catálogo local usando 3 niveles
 * estrictos de seguridad:
 * - 'exact': Código único coincidente 1:1 en `purchaseCode` o `barcode`.
 * - 'suggested': Similitud de nombre fuerte (requiere corroboración manual obligatoria).
 * - 'unmatched': Sin coincidencia confiable (vincular, crear nuevo o ignorar).
 */
export function matchInvoiceItems(
  aiItems: AiInvoiceItemRaw[],
  products: Product[],
): InvoiceReviewRow[] {
  return aiItems.map((raw, index) => {
    const codeClean = cleanCode(raw.code || '')
    let exactMatches: Product[] = []

    if (codeClean.length >= 2) {
      exactMatches = products.filter((p) => {
        const pc = cleanCode(p.purchaseCode ?? '')
        const bc = cleanCode(p.barcode ?? '')
        return (pc && pc === codeClean) || (bc && bc === codeClean)
      })
    }

    if (exactMatches.length === 1) {
      const prod = exactMatches[0]
      return {
        rowId: `inv-${index}-${codeClean || 'item'}`,
        raw,
        confidence: 'exact',
        matchedProductId: prod.id,
        confirmed: true,
        ignored: false,
        saveCodeToProduct: false,
        updateCost: false,
        receivedQty: 0,
      }
    }

    // Si hay múltiples productos con el mismo código o no hubo código exacto, buscar sugerencia por nombre
    let bestProd: Product | undefined
    let bestScore = 0
    for (const p of products) {
      const score = nameSimilarity(raw.description, p.name)
      if (score > bestScore) {
        bestScore = score
        bestProd = p
      }
    }

    if (bestProd && bestScore >= 0.4) {
      return {
        rowId: `inv-${index}-${codeClean || 'sug'}`,
        raw,
        confidence: 'suggested',
        suggestedProductId: bestProd.id,
        confirmed: false, // SIEMPRE requiere corroboración humana
        ignored: false,
        saveCodeToProduct: Boolean(codeClean),
        updateCost: false,
        receivedQty: 0,
      }
    }

    return {
      rowId: `inv-${index}-new`,
      raw,
      confidence: 'unmatched',
      confirmed: false,
      ignored: false,
      saveCodeToProduct: Boolean(codeClean),
      updateCost: false,
      receivedQty: 0,
    }
  })
}

/**
 * Comprime la foto de la factura en el navegador (máx 1400px, JPEG 0.82)
 * para subir rápido y nunca exceder el límite de Vercel.
 */
export function compressInvoiceImage(file: File): Promise<{ base64: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('No se pudo leer el archivo de imagen'))
    reader.onload = () => {
      const img = new Image()
      img.onerror = () => reject(new Error('Archivo de imagen inválido'))
      img.onload = () => {
        const MAX_DIM = 1400
        let { width, height } = img
        if (width > MAX_DIM || height > MAX_DIM) {
          const ratio = Math.min(MAX_DIM / width, MAX_DIM / height)
          width = Math.round(width * ratio)
          height = Math.round(height * ratio)
        }
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        const ctx = canvas.getContext('2d')
        if (!ctx) {
          reject(new Error('No se pudo inicializar el procesador de imagen'))
          return
        }
        ctx.drawImage(img, 0, 0, width, height)
        const dataUrl = canvas.toDataURL('image/jpeg', 0.82)
        const base64 = dataUrl.split(',')[1] ?? ''
        resolve({ base64, mimeType: 'image/jpeg' })
      }
      img.src = String(reader.result)
    }
    reader.readAsDataURL(file)
  })
}

const GEMINI_KEY_STORAGE = 'pos_gemini_api_key'

export function loadGeminiApiKey(): string {
  try {
    return localStorage.getItem(GEMINI_KEY_STORAGE) ?? ''
  } catch {
    return ''
  }
}

export function saveGeminiApiKey(key: string): void {
  try {
    const clean = key.trim()
    if (clean) localStorage.setItem(GEMINI_KEY_STORAGE, clean)
    else localStorage.removeItem(GEMINI_KEY_STORAGE)
  } catch {
    // noop
  }
}

async function parseInvoiceDirectGemini(
  apiKey: string,
  imageBase64: string,
  mimeType: string,
): Promise<ParsedInvoiceResult> {
  const prompt = [
    'Eres un asistente experto en facturación de tiendas de pinturas y ferreterías en México.',
    'Analiza la imagen de esta factura, remisión o nota de proveedor y extrae ÚNICAMENTE los renglones de mercancía física.',
    'Reglas estrictas:',
    '1. En "code", coloca el código/clave de producto o SKU del proveedor exactamente como aparece ("" si no tiene).',
    '2. En "description", coloca el nombre/descripción del producto.',
    '3. En "qty", coloca la cantidad numérica facturada.',
    '4. En "unit", normaliza a: pieza, litro, medio, cuarto, galon, cubeta, kg, metro, bolsa, caja.',
    '5. En "unitCost", coloca el precio unitario numérico (0 si no es legible).',
    '6. OMITE fletes, envíos, subtotales, IVA o totales.',
  ].join('\n')

  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(apiKey)}`
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: prompt },
            { inline_data: { mime_type: mimeType, data: imageBase64 } },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json',
        responseSchema: {
          type: 'OBJECT',
          properties: {
            supplierName: { type: 'STRING' },
            invoiceFolio: { type: 'STRING' },
            items: {
              type: 'ARRAY',
              items: {
                type: 'OBJECT',
                properties: {
                  code: { type: 'STRING' },
                  description: { type: 'STRING' },
                  qty: { type: 'NUMBER' },
                  unit: { type: 'STRING' },
                  unitCost: { type: 'NUMBER' },
                },
                required: ['code', 'description', 'qty', 'unit', 'unitCost'],
              },
            },
          },
          required: ['supplierName', 'invoiceFolio', 'items'],
        },
      },
    }),
  })

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '')
    throw new Error(`Error de Gemini (${resp.status}): ${errText.slice(0, 180)}`)
  }
  const json = (await resp.json()) as {
    candidates?: { content?: { parts?: { text?: string }[] } }[]
  }
  const rawText = json?.candidates?.[0]?.content?.parts?.[0]?.text ?? '{}'
  const parsed = JSON.parse(rawText) as Partial<ParsedInvoiceResult>
  return {
    supplierName: String(parsed.supplierName || '').trim(),
    invoiceFolio: String(parsed.invoiceFolio || '').trim(),
    items: Array.isArray(parsed.items) ? parsed.items : [],
  }
}

export async function testGeminiConnection(overrideKey?: string): Promise<{ ok: boolean; source: string }> {
  const clientKey = (overrideKey ?? loadGeminiApiKey()).trim()
  const token = getSyncToken()

  try {
    const resp = await fetch(`${API_BASE}/parse-invoice`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ test: true, apiKey: clientKey || undefined }),
    })

    if (resp.ok) {
      const data = (await resp.json().catch(() => ({}))) as { source?: string }
      return { ok: true, source: data.source || 'vercel_env' }
    }

    // Si en desarrollo local /api/parse-invoice devuelve 404 y tenemos clientKey, probar directo
    if ((resp.status === 404 || resp.status === 405) && clientKey) {
      const directResp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(clientKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [{ text: 'OK' }] }] }),
        },
      )
      if (!directResp.ok) {
        throw new Error(`API Key inválida o sin cuota (${directResp.status})`)
      }
      return { ok: true, source: 'client_local' }
    }

    const errData = (await resp.json().catch(() => ({}))) as { error?: string }
    throw new Error(errData.error || `Error del servidor (HTTP ${resp.status})`)
  } catch (e) {
    if (clientKey && e instanceof TypeError) {
      const directResp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(clientKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [{ text: 'OK' }] }] }),
        },
      )
      if (!directResp.ok) throw new Error(`API Key inválida (${directResp.status})`)
      return { ok: true, source: 'client_local' }
    }
    throw e
  }
}

export async function parseInvoiceWithAi(
  imageBase64: string,
  mimeType: string,
): Promise<ParsedInvoiceResult> {
  const token = getSyncToken()
  const clientKey = loadGeminiApiKey().trim()

  try {
    const resp = await fetch(`${API_BASE}/parse-invoice`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ imageBase64, mimeType, apiKey: clientKey || undefined }),
    })

    if ((resp.status === 404 || resp.status === 405 || resp.status === 503) && clientKey) {
      return await parseInvoiceDirectGemini(clientKey, imageBase64, mimeType)
    }

    const data = (await resp.json().catch(() => ({}))) as Partial<ParsedInvoiceResult> & {
      error?: string
    }

    if (!resp.ok) {
      throw new Error(data.error || `Error del servidor (HTTP ${resp.status})`)
    }

    return {
      supplierName: data.supplierName ?? '',
      invoiceFolio: data.invoiceFolio ?? '',
      items: Array.isArray(data.items) ? data.items : [],
    }
  } catch (e) {
    if (clientKey && e instanceof TypeError) {
      return await parseInvoiceDirectGemini(clientKey, imageBase64, mimeType)
    }
    throw e
  }
}
