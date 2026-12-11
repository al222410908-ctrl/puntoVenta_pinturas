/**
 * Vercel Serverless Function: /api/parse-invoice
 *
 * Analiza una foto o imagen de factura / nota de remisión usando Gemini Vision
 * con salida JSON estructurada y devuelve los renglones de mercancía para
 * revisión humana antes de tocar la base de datos.
 */

import pg from 'pg'
import {
  jsonResponse,
  handleOptions,
  bearerFrom,
  isAuthed,
  readBody,
  SYNC_DATA_TABLE,
} from './_helpers.mjs'

const { Pool } = pg

const DATABASE_URL = process.env.DATABASE_URL ?? ''
const SYNC_TOKEN = process.env.SYNC_TOKEN ?? ''
const GEMINI_API_KEY = process.env.GEMINI_API_KEY ?? ''

const ROW_ID = 1

const pool = DATABASE_URL
  ? new Pool({
      connectionString: DATABASE_URL,
      max: 2,
      connectionTimeoutMillis: 10_000,
      ssl: { rejectUnauthorized: false },
    })
  : null

async function readGateData() {
  if (!pool) return null
  const client = await pool.connect()
  try {
    const { rows } = await client.query(
      `SELECT data FROM public.${SYNC_DATA_TABLE} WHERE id = $1`,
      [ROW_ID],
    )
    return rows[0]?.data ?? null
  } finally {
    client.release()
  }
}

const RESPONSE_SCHEMA = {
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
}

export default async function handler(req, res) {
  if (handleOptions(req, res)) return

  if (req.method !== 'POST') {
    return jsonResponse(res, { error: 'Método no permitido' }, 405)
  }

  try {
    const bearer = bearerFrom(req)
    const data = await readGateData()
    if (!isAuthed(data, bearer, SYNC_TOKEN)) {
      return jsonResponse(res, { error: 'No autorizado (PIN inválido o expirado)' }, 401)
    }

    const body = await readBody(req, 10_000_000)
    const apiKey =
      GEMINI_API_KEY || (typeof body?.apiKey === 'string' ? body.apiKey.trim() : '')

    if (!apiKey) {
      return jsonResponse(
        res,
        {
          error:
            'Falta configurar la Gemini API Key (en Ajustes de la app o en las variables de entorno de Vercel).',
        },
        503,
      )
    }

    if (body?.test === true) {
      const testUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(apiKey)}`
      const testResp = await fetch(testUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: 'Responde únicamente OK' }] }],
        }),
      })
      if (!testResp.ok) {
        const errText = await testResp.text().catch(() => '')
        return jsonResponse(
          res,
          { error: `API Key inválida o sin cuota (${testResp.status}): ${errText.slice(0, 160)}` },
          502,
        )
      }
      return jsonResponse(res, {
        ok: true,
        source: GEMINI_API_KEY ? 'vercel_env' : 'client_key',
      })
    }

    const imageBase64 = typeof body?.imageBase64 === 'string' ? body.imageBase64 : ''
    const mimeType = typeof body?.mimeType === 'string' ? body.mimeType : 'image/jpeg'

    if (!imageBase64) {
      return jsonResponse(res, { error: 'No se recibió ninguna imagen de factura' }, 400)
    }

    const prompt = [
      'Eres un asistente experto en facturación de tiendas de pinturas y ferreterías en México.',
      'Analiza la imagen de esta factura, remisión o nota de proveedor y extrae ÚNICAMENTE los renglones de mercancía física.',
      'Reglas estrictas:',
      '1. En "code", coloca el código/clave de producto o SKU del proveedor exactamente como aparece (sin inventar; "" si no tiene).',
      '2. En "description", coloca el nombre/descripción del producto tal como viene en la nota.',
      '3. En "qty", coloca la cantidad numérica facturada.',
      '4. En "unit", normaliza a una de: pieza, litro, medio, cuarto, galon, cubeta, kg, metro, bolsa, caja.',
      '5. En "unitCost", coloca el precio unitario numérico (sin signo $ ni comas; 0 si no es legible).',
      '6. OMITE por completo renglones de flete, envío, maniobra, descuentos globales, subtotal, IVA o total final.',
    ].join('\n')

    const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(apiKey)}`

    const geminiResp = await fetch(geminiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: prompt },
              {
                inline_data: {
                  mime_type: mimeType,
                  data: imageBase64,
                },
              },
            ],
          },
        ],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: 'application/json',
          responseSchema: RESPONSE_SCHEMA,
        },
      }),
    })

    if (!geminiResp.ok) {
      const errText = await geminiResp.text().catch(() => '')
      return jsonResponse(
        res,
        { error: `Error de Gemini (${geminiResp.status}): ${errText.slice(0, 220)}` },
        502,
      )
    }

    const geminiJson = await geminiResp.json()
    const rawText = geminiJson?.candidates?.[0]?.content?.parts?.[0]?.text ?? '{}'
    const parsed = JSON.parse(rawText)

    return jsonResponse(res, {
      supplierName: String(parsed.supplierName || '').trim(),
      invoiceFolio: String(parsed.invoiceFolio || '').trim(),
      items: Array.isArray(parsed.items) ? parsed.items : [],
    })
  } catch (err) {
    return jsonResponse(
      res,
      { error: err instanceof Error ? err.message : 'Error interno procesando factura' },
      500,
    )
  }
}
