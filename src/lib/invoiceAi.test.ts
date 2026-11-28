import { describe, expect, it } from 'vitest'
import type { Product } from '../types'
import { matchInvoiceItems, normalizeAiUnit } from './invoiceAi'

const PRODUCTS: Product[] = [
  {
    id: 'p1',
    name: 'Thinner Standard 4 Litros',
    purchaseCode: '12 36 1',
    barcode: '7501111111111',
    unit: 'litro',
    fractional: true,
    price: 210,
    cost: 145,
    stock: 10,
    minStock: 4,
  },
  {
    id: 'p2',
    name: 'Clavo Concreto 1 Pulgada',
    purchaseCode: 'CLV-100',
    unit: 'kg',
    fractional: true,
    price: 90,
    cost: 60,
    stock: 5,
    minStock: 2,
  },
]

describe('matchInvoiceItems', () => {
  it('clasifica como exact cuando purchaseCode coincide ignorando espacios', () => {
    const res = matchInvoiceItems(
      [{ code: '12361', description: 'THIN STD 4L', qty: 6, unit: 'pieza', unitCost: 145 }],
      PRODUCTS,
    )
    expect(res[0].confidence).toBe('exact')
    expect(res[0].matchedProductId).toBe('p1')
    expect(res[0].confirmed).toBe(true)
  })

  it('clasifica como suggested y NO confirma solo cuando coincide por nombre sin código', () => {
    const res = matchInvoiceItems(
      [{ code: '', description: 'Clavo Concreto 1 Pulgada Caja', qty: 2, unit: 'kg', unitCost: 62 }],
      PRODUCTS,
    )
    expect(res[0].confidence).toBe('suggested')
    expect(res[0].suggestedProductId).toBe('p2')
    expect(res[0].confirmed).toBe(false)
  })

  it('clasifica como unmatched cuando es un producto nuevo', () => {
    const res = matchInvoiceItems(
      [{ code: '99999', description: 'Rodillo Felpa Extra 9 Pulg', qty: 12, unit: 'pieza', unitCost: 38 }],
      PRODUCTS,
    )
    expect(res[0].confidence).toBe('unmatched')
    expect(res[0].confirmed).toBe(false)
  })

  it('normaliza unidades de factura correctamente', () => {
    expect(normalizeAiUnit('PZA')).toBe('pieza')
    expect(normalizeAiUnit('Cubeta')).toBe('cubeta')
    expect(normalizeAiUnit('Kilos')).toBe('kg')
    expect(normalizeAiUnit('Galón')).toBe('galon')
  })
})
