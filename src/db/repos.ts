import { db } from './db'
import type {
  Backup,
  CashEntry,
  CashShift,
  Container,
  MermaReason,
  Payment,
  Product,
  Purchase,
  PurchaseItem,
  PurchaseOrder,
  PurchaseOrderItem,
  OrderStatus,
  Quote,
  QuoteItem,
  Sale,
  SaleItem,
  SalePresentation,
  ShiftSalesSummary,
  Supplier,
  Tombstone,
  Unit,
} from '../types'
import { round2, uid } from '../lib/utils'
import { notifyLocalChange } from '../lib/sync'
import { toBaseQty, presentationFactor, unitFactor, isLiquid, toExactLiters, fromExactLiters, snapToCommercialGrid } from '../lib/units'

export interface CartLine {
  productId: string
  name: string
  photo?: string
  unit: SaleItem['unit']
  fractional?: boolean
  /** Presentaciones disponibles para vender este producto */
  presentations: SalePresentation[]
  /** Presentación seleccionada en la línea */
  saleUnit: SaleItem['unit']
  /** Cantidad en la presentación seleccionada */
  qty: number
  /** Cantidad convertida a la unidad base del producto */
  baseQty: number
  /** Stock actual del producto en la unidad base */
  stock?: number
  /** Precio unitario en la unidad base (p.price) */
  unitPrice: number
  /** Precio por presentación si la presentación tiene precio propio (ej. 1 medio = $60) */
  salePrice?: number
  customTotal?: number
  cost: number
}

export function cartToQuoteItems(lines: CartLine[]): QuoteItem[] {
  return lines.map((l) => {
    const factor = presentationFactor({ unit: l.unit, salePresentations: l.presentations }, l.saleUnit)
    const baseQty = isLiquid(l.unit) && isLiquid(l.saleUnit)
      ? fromExactLiters(toExactLiters(l.qty, l.saleUnit), l.unit)
      : (l.baseQty ?? toBaseQty(l.qty, factor, l.saleUnit, l.unit))
    const lineTotal =
      l.customTotal != null
        ? round2(l.customTotal)
        : l.salePrice != null
          ? round2(l.qty * l.salePrice)
          : round2(baseQty * l.unitPrice)
    const unitPrice = l.salePrice != null ? round2(l.salePrice / (factor || 1)) : l.unitPrice
    return {
      productId: l.productId,
      name: l.name,
      unit: l.unit,
      qty: baseQty,
      unitPrice,
      cost: l.cost,
      lineTotal,
      saleUnit: l.saleUnit,
      saleQty: l.qty,
    }
  })
}

export async function createQuote(
  lines: CartLine[],
  customerName?: string,
  customerPhone?: string,
  notes?: string,
  validityDays = 15,
): Promise<Quote> {
  const items = cartToQuoteItems(lines)
  const total = round2(items.reduce((s, i) => s + i.lineTotal, 0))
  const lastQuote = await db.quotes.orderBy('date').last()
  const now = Date.now()
  const quote: Quote = {
    id: uid(),
    folio: (lastQuote?.folio ?? 0) + 1,
    date: now,
    validUntil: now + validityDays * 86_400_000,
    items,
    total,
    customerName: customerName?.trim() || undefined,
    customerPhone: customerPhone?.trim() || undefined,
    notes: notes?.trim() || undefined,
  }
  await db.quotes.add(quote)
  return quote
}

export async function deleteQuote(id: string): Promise<void> {
  await db.quotes.delete(id)
}

export async function quoteToCartLines(quote: Quote): Promise<CartLine[]> {
  const products = await db.products.toArray()
  const pMap = new Map(products.map((p) => [p.id, p]))
  return quote.items.map((it) => {
    const prod = pMap.get(it.productId)
    const saleUnit = it.saleUnit ?? it.unit
    const qty = it.saleQty ?? it.qty
    const baseUnit = prod?.unit ?? it.unit
    const factor = prod ? presentationFactor(prod, saleUnit) : 1
    const baseQty = toBaseQty(qty, factor, saleUnit, baseUnit)
    return {
      productId: it.productId,
      name: it.name,
      unit: baseUnit,
      saleUnit,
      qty,
      baseQty,
      stock: prod?.stock ?? 0,
      unitPrice: prod?.price ?? it.unitPrice,
      salePrice: it.saleQty ? round2(it.lineTotal / it.saleQty) : it.unitPrice,
      cost: it.cost,
      fractional: prod?.fractional,
      presentations: prod?.salePresentations ?? [],
    }
  })
}

export function cartToItems(lines: CartLine[]): SaleItem[] {
  return lines.map((l) => {
    const factor = presentationFactor({ unit: l.unit, salePresentations: l.presentations }, l.saleUnit)
    const baseQty = isLiquid(l.unit) && isLiquid(l.saleUnit)
      ? fromExactLiters(toExactLiters(l.qty, l.saleUnit), l.unit)
      : (l.baseQty ?? toBaseQty(l.qty, factor, l.saleUnit, l.unit))
    const lineTotal =
      l.customTotal != null
        ? round2(l.customTotal)
        : l.salePrice != null
          ? round2(l.qty * l.salePrice)
          : round2(baseQty * l.unitPrice)
    const unitPrice = l.salePrice != null ? round2(l.salePrice / (factor || 1)) : l.unitPrice
    return {
      productId: l.productId,
      name: l.name,
      unit: l.unit,
      qty: baseQty,
      unitPrice,
      cost: l.cost,
      lineTotal,
      saleUnit: l.saleUnit,
      saleQty: l.qty,
    }
  })
}

export async function registerSale(
  lines: CartLine[],
  payments: Payment[],
  notes?: string,
  customerName?: string,
  customerPhone?: string,
): Promise<Sale> {
  const items = cartToItems(lines)
  const total = round2(items.reduce((s, i) => s + i.lineTotal, 0))
  const lastSale = await db.sales.orderBy('date').last()
  const sale: Sale = {
    id: uid(),
    folio: (lastSale?.folio ?? 0) + 1,
    date: Date.now(),
    items,
    payments,
    total,
    notes: notes?.trim() || undefined,
    customerName: customerName?.trim() || undefined,
    customerPhone: customerPhone?.trim() || undefined,
  }
  await db.transaction(
    'rw',
    [db.sales, db.products, db.stockMovements],
    async () => {
      await db.sales.add(sale)
      for (const item of items) {
        const product = await db.products.get(item.productId)
        if (product) {
          let next: number
          if (isLiquid(product.unit)) {
            const currentLiters = toExactLiters(product.stock, product.unit)
            const soldLiters = toExactLiters(item.saleQty ?? item.qty, item.saleUnit ?? item.unit)
            if (soldLiters > currentLiters + 1e-4) {
              throw new Error(`Stock insuficiente para ${item.name}: solo hay ${currentLiters} Litro(s)`)
            }
            const remainingLiters = snapToCommercialGrid(Math.max(0, currentLiters - soldLiters))
            next = fromExactLiters(remainingLiters, product.unit)
          } else {
            next = round2(product.stock - item.qty)
            if (next < 0) {
              throw new Error(`Stock insuficiente para ${item.name}: solo hay ${round2(product.stock)} ${item.unit}(s)`)
            }
          }
          await db.products.update(item.productId, { stock: next, updatedAt: sale.date })
        }
        await db.stockMovements.add({
          id: uid(),
          date: sale.date,
          type: 'venta',
          productId: item.productId,
          productName: item.name,
          unit: item.unit,
          qty: -item.qty,
          refId: sale.id,
        })
      }
    },
  )
  notifyLocalChange()
  return sale
}

export async function markDeleted(
  table: Tombstone['table'],
  recordId: string,
  at: number = Date.now(),
): Promise<void> {
  await db.tombstones.put({ id: `${table}:${recordId}`, table, recordId, at })
}

export async function undoLastSale(): Promise<Sale | null> {
  const last = await db.sales.orderBy('date').last()
  if (!last) return null
  const now = Date.now()
  await db.transaction(
    'rw',
    [db.sales, db.products, db.stockMovements, db.tombstones],
    async () => {
      await db.sales.delete(last.id!)
      await markDeleted('sales', last.id!, now)
      for (const item of last.items) {
        const product = await db.products.get(item.productId)
        if (product) {
          let next: number
          if (isLiquid(product.unit)) {
            const currentLiters = toExactLiters(product.stock, product.unit)
            const returnedLiters = toExactLiters(item.saleQty ?? item.qty, item.saleUnit ?? item.unit)
            const newLiters = snapToCommercialGrid(currentLiters + returnedLiters)
            next = fromExactLiters(newLiters, product.unit)
          } else {
            next = round2(product.stock + item.qty)
          }
          await db.products.update(item.productId, {
            stock: next,
            updatedAt: now,
          })
        }
        await db.stockMovements.add({
          id: uid(),
          date: now,
          type: 'devolucion',
          productId: item.productId,
          productName: item.name,
          unit: item.unit,
          qty: item.qty,
          note: 'Deshacer venta',
          refId: last.id,
        })
      }
    },
  )
  notifyLocalChange()
  return last
}

export interface ReturnSaleItemInput {
  saleId: string
  itemIndex: number
  qtyToReturn: number
  reason: string
  refundCash: boolean
  refundAmount?: number
}

export async function returnSaleItem(input: ReturnSaleItemInput): Promise<{
  sale: Sale
  returnedStock: number
  refundAmount?: number
}> {
  const sale = await db.sales.get(input.saleId)
  if (!sale) throw new Error('Venta no encontrada')
  const item = sale.items[input.itemIndex]
  if (!item) throw new Error('Artículo no encontrado en la venta')

  const originalQty = item.saleQty ?? item.qty
  const currentReturned = item.returnedQty ?? 0
  const availableToReturn = round2(originalQty - currentReturned)

  if (input.qtyToReturn <= 0) {
    throw new Error('La cantidad a devolver debe ser mayor a 0')
  }
  if (input.qtyToReturn > availableToReturn + 1e-4) {
    throw new Error(`Solo se pueden devolver hasta ${availableToReturn} ${item.saleUnit ?? item.unit}(s)`)
  }

  const now = Date.now()
  let returnedBaseQty = input.qtyToReturn
  let returnedProductStock = 0

  await db.transaction(
    'rw',
    [db.sales, db.products, db.stockMovements, db.cashEntries, db.cashShifts],
    async () => {
      // 1. Restaurar inventario del producto
      const product = await db.products.get(item.productId)
      if (product) {
        let nextStock: number
        if (isLiquid(product.unit)) {
          const currentLiters = toExactLiters(product.stock, product.unit)
          const returnedLiters = toExactLiters(input.qtyToReturn, item.saleUnit ?? item.unit)
          const newLiters = snapToCommercialGrid(currentLiters + returnedLiters)
          nextStock = fromExactLiters(newLiters, product.unit)
          returnedBaseQty = fromExactLiters(returnedLiters, product.unit)
        } else {
          nextStock = round2(product.stock + input.qtyToReturn)
          returnedBaseQty = round2(input.qtyToReturn)
        }
        await db.products.update(product.id, {
          stock: nextStock,
          updatedAt: now,
        })
        returnedProductStock = nextStock
      }

      // 2. Registrar movimiento de stock de tipo 'devolucion'
      await db.stockMovements.add({
        id: uid(),
        date: now,
        type: 'devolucion',
        productId: item.productId,
        productName: item.name,
        unit: item.unit,
        qty: returnedBaseQty,
        note: `Devolución nota #${sale.folio ?? sale.id.slice(0, 8)} (${input.reason.trim() || 'Cliente'})`,
        refId: sale.id,
      })

      // 3. Actualizar la venta con la cantidad devuelta
      const updatedItems = [...sale.items]
      updatedItems[input.itemIndex] = {
        ...item,
        returnedQty: round2(currentReturned + input.qtyToReturn),
      }
      const noteAppend = `[Devolución: ${input.qtyToReturn} ${item.saleUnit ?? item.unit} (${input.reason.trim() || 'Cliente'})]`
      const updatedSale: Sale = {
        ...sale,
        items: updatedItems,
        notes: sale.notes ? `${sale.notes} | ${noteAppend}` : noteAppend,
      }
      await db.sales.put(updatedSale)

      // 4. Si se solicitó reembolso en efectivo de caja
      if (input.refundCash && input.refundAmount && input.refundAmount > 0) {
        const activeShifts = await db.cashShifts.where('status').equals('abierto').toArray()
        const currentShift = activeShifts.sort((a, b) => b.openedAt - a.openedAt)[0]
        const entry: CashEntry = {
          id: uid(),
          date: now,
          type: 'egreso',
          concept: `Reembolso devolución #${sale.folio ?? sale.id.slice(0, 8)}: ${item.name}`,
          category: 'operativo',
          subCategory: 'otro',
          amount: round2(input.refundAmount),
          note: input.reason.trim() || undefined,
          shiftId: currentShift?.id,
          updatedAt: now,
        }
        await db.cashEntries.add(entry)
      }
    },
  )

  notifyLocalChange()
  const freshSale = await db.sales.get(sale.id)
  return {
    sale: freshSale ?? sale,
    returnedStock: returnedProductStock,
    refundAmount: input.refundCash ? input.refundAmount : undefined,
  }
}

export function pkgUnits(product: Product): number {
  return product.isPackage && product.pkgUnits ? product.pkgUnits : 1
}

export function packagesFromUnits(product: Product, units: number): number {
  const u = pkgUnits(product)
  return product.fractional ? round2(units / u) : Math.ceil(units / u)
}

export function unitsFromPackages(product: Product, packages: number): number {
  return round2(packages * pkgUnits(product))
}

export async function saveContainer(input: {
  id?: string
  name: string
  liters: number
}): Promise<Container> {
  const name = input.name.trim()
  if (!name) throw new Error('El nombre del envase es obligatorio')
  if (!(input.liters > 0)) throw new Error('El contenido en litros debe ser mayor a 0')
  const existing = input.id ? await db.containers.get(input.id) : undefined
  const rec: Container = {
    id: existing?.id ?? uid(),
    name,
    liters: round2(input.liters),
    updatedAt: Date.now(),
  }
  await db.containers.put(rec)
  notifyLocalChange()
  return rec
}

export async function deleteContainer(id: string): Promise<void> {
  const now = Date.now()
  await db.transaction('rw', [db.containers, db.tombstones], async () => {
    await db.containers.delete(id)
    await markDeleted('containers', id, now)
  })
  notifyLocalChange()
}

/**
 * Unidades base del producto que aporta 1 envase.
 * Ej. Tanque de 50 L sobre producto con unidad "litro" → 50; con unidad "galón" → 13.21.
 */
export function containerBaseQty(container: Container, product: Product): number {
  return round2(container.liters / unitFactor(product.unit))
}

export async function registerPurchase(
  supplierId: string | undefined,
  items: PurchaseItem[],
  notes?: string,
): Promise<Purchase> {
  const supplierName = supplierId
    ? (await db.suppliers.get(supplierId))?.name
    : undefined
  const total = round2(items.reduce((s, i) => s + i.lineTotal, 0))
  const purchase: Purchase = {
    id: uid(),
    date: Date.now(),
    supplierId,
    supplierName,
    items,
    total,
    notes,
  }
  await db.transaction(
    'rw',
    [db.purchases, db.products, db.stockMovements],
    async () => {
      await db.purchases.add(purchase)
      for (const item of items) {
        const product = await db.products.get(item.productId)
        if (product) {
          await db.products.update(item.productId, {
            stock: round2(product.stock + item.qty),
            cost: item.unitCost,
            updatedAt: purchase.date,
          })
        }
        await db.stockMovements.add({
          id: uid(),
          date: purchase.date,
          type: 'compra',
          productId: item.productId,
          productName: item.name,
          unit: item.unit,
          qty: item.qty,
          refId: purchase.id,
        })
      }
    },
  )
  notifyLocalChange()
  return purchase
}

export async function adjustStock(
  product: Product,
  qty: number,
  note?: string,
): Promise<void> {
  if (!qty) return
  const unitCost = product.cost || 0
  const totalCost = round2(qty * unitCost)
  await db.transaction(
    'rw',
    [db.products, db.stockMovements],
    async () => {
      await db.products.update(product.id, {
        stock: round2(product.stock + qty),
        updatedAt: Date.now(),
      })
      await db.stockMovements.add({
        id: uid(),
        date: Date.now(),
        type: 'ajuste',
        productId: product.id,
        productName: product.name,
        unit: product.unit,
        qty,
        cost: unitCost,
        totalCost,
        note,
      })
    },
  )
  notifyLocalChange()
}

export async function registerMerma(
  product: Product,
  qty: number,
  reason: MermaReason,
  note?: string,
): Promise<void> {
  if (qty <= 0) throw new Error('La cantidad debe ser mayor a cero')
  if (product.stock < qty) {
    throw new Error(`Stock insuficiente: solo hay ${product.stock} ${product.unit}(s)`)
  }
  const unitCost = product.cost || 0
  const totalCost = round2(qty * unitCost)
  await db.transaction('rw', [db.products, db.stockMovements], async () => {
    await db.products.update(product.id, {
      stock: round2(product.stock - qty),
      updatedAt: Date.now(),
    })
    await db.stockMovements.add({
      id: uid(),
      date: Date.now(),
      type: 'merma',
      productId: product.id,
      productName: product.name,
      unit: product.unit,
      qty: -qty,
      cost: unitCost,
      totalCost,
      mermaReason: reason,
      note,
    })
  })
  notifyLocalChange()
}

export interface AuditItemAdjustment {
  product: Product
  countedStock: number
  note?: string
}

export async function applyInventoryAudit(
  items: AuditItemAdjustment[],
  generalNote?: string,
): Promise<{ adjustedCount: number; netCostDiff: number }> {
  const now = Date.now()
  let adjustedCount = 0
  let netCostDiff = 0

  await db.transaction('rw', [db.products, db.stockMovements], async () => {
    for (const item of items) {
      const diff = round2(item.countedStock - item.product.stock)
      if (Math.abs(diff) > 0.0001) {
        adjustedCount++
        const unitCost = item.product.cost || 0
        const costDiff = round2(diff * unitCost)
        netCostDiff = round2(netCostDiff + costDiff)

        await db.products.update(item.product.id, {
          stock: item.countedStock,
          updatedAt: now,
        })

        await db.stockMovements.add({
          id: uid(),
          date: now,
          type: 'ajuste',
          productId: item.product.id,
          productName: item.product.name,
          unit: item.product.unit,
          qty: diff,
          cost: unitCost,
          totalCost: costDiff,
          note: item.note || generalNote || 'Ajuste por toma de inventario físico',
        })
      }
    }
  })

  notifyLocalChange()
  return { adjustedCount, netCostDiff }
}

export async function createOrder(
  supplierId: string | undefined,
  items: PurchaseOrderItem[],
): Promise<PurchaseOrder> {
  const supplierName = supplierId
    ? (await db.suppliers.get(supplierId))?.name
    : undefined
  const order: PurchaseOrder = {
    id: uid(),
    date: Date.now(),
    supplierId,
    supplierName,
    items,
    total: round2(items.reduce((s, i) => s + i.lineTotal, 0)),
    status: 'pendiente',
  }
  await db.purchaseOrders.add(order)
  notifyLocalChange()
  return order
}

export async function purchaseFromOrder(orderId: string): Promise<Purchase> {
  const order = await db.purchaseOrders.get(orderId)
  if (!order) throw new Error('Orden no encontrada')
  if (order.status !== 'pendiente') {
    throw new Error('La orden ya no está pendiente')
  }
  let purchase!: Purchase
  await db.transaction(
    'rw',
    [
      db.purchaseOrders,
      db.purchases,
      db.products,
      db.stockMovements,
    ],
    async () => {
      const current = await db.purchaseOrders.get(orderId)
      if (current && current.status !== 'pendiente') {
        throw new Error('La orden ya fue recibida')
      }
      await db.purchaseOrders.update(orderId, { status: 'comprada' })
      purchase = await registerPurchase(
        order.supplierId,
        order.items.map((i) => ({
          productId: i.productId,
          name: i.name,
          unit: i.unit,
          qty: i.qty,
          unitCost: i.unitCost,
          lineTotal: i.lineTotal,
        })),
        `Compra desde orden ${order.id.slice(0, 8)}`,
      )
    },
  )
  return purchase
}

export async function cancelOrder(orderId: string): Promise<void> {
  await db.purchaseOrders.update(orderId, { status: 'cancelada' })
  notifyLocalChange()
}

export type RestockUrgency = 'critico' | 'urgente' | 'preventivo'

export interface RestockSuggestion {
  product: Product
  suggestedQty: number
  lineTotal: number
  dailyVelocity: number
  leadTimeDays: number
  daysRemaining: number | null
  urgency: RestockUrgency
  supplierName?: string
  supplierPhone?: string
  supplierContact?: string
  soldIn30Days: number
  isTopSeller: boolean
  isOutOfStock: boolean
  isBelowMin: boolean
}

export function suggestedQty(
  product: Product,
  leadTimeDays: number = 3,
  dailyVelocity: number = 0,
): number {
  const leadTimeDemand = round2(dailyVelocity * leadTimeDays)
  // Reorder point: stock mínimo + demanda durante el lead time
  const reorderPoint = round2(product.minStock + leadTimeDemand)
  // Objetivo: cubrir reorder point + margen de seguridad (1.5x)
  const target = Math.max(product.minStock * 2, reorderPoint * 1.5) - product.stock
  if (target <= 0) return 0
  return product.fractional
    ? Math.round(target * 10) / 10
    : Math.ceil(target)
}

export async function restockSuggestions(): Promise<RestockSuggestion[]> {
  const [products, suppliers, sales] = await Promise.all([
    db.products.toArray(),
    db.suppliers.toArray(),
    db.sales.where('date').aboveOrEqual(Date.now() - 30 * 86400000).toArray(),
  ])

  const supplierMap = new Map<string, Supplier>()
  for (const s of suppliers) {
    supplierMap.set(s.id, s)
  }

  const salesMap = new Map<string, number>()
  for (const sale of sales) {
    for (const item of sale.items) {
      const prev = salesMap.get(item.productId) ?? 0
      salesMap.set(item.productId, prev + item.qty)
    }
  }

  // Identificar el umbral para ser "Top Seller" (productos en el 25% superior de volumen vendido)
  const allSoldValues = [...salesMap.values()].filter((v) => v > 0).sort((a, b) => b - a)
  const topSellerThreshold = allSoldValues.length > 0
    ? allSoldValues[Math.min(allSoldValues.length - 1, Math.floor(allSoldValues.length * 0.25))]
    : 1

  const suggestions: RestockSuggestion[] = []

  for (const product of products) {
    const supplier = product.supplierId ? supplierMap.get(product.supplierId) : undefined
    const leadTimeDays = supplier?.leadTimeDays && supplier.leadTimeDays > 0 ? supplier.leadTimeDays : 3
    const soldIn30Days = salesMap.get(product.id) ?? 0
    const dailyVelocity = round2(soldIn30Days / 30)
    const leadTimeDemand = round2(dailyVelocity * leadTimeDays)
    const reorderPoint = round2(product.minStock + leadTimeDemand)

    const daysRemaining = dailyVelocity > 0 ? round2(product.stock / dailyVelocity) : null
    const isOutOfStock = product.stock <= 0
    const isBelowMin = product.stock <= product.minStock
    const isTopSeller = soldIn30Days >= topSellerThreshold && soldIn30Days > 0
    const needsRestock = isOutOfStock || isBelowMin || product.stock <= reorderPoint

    if (needsRestock) {
      const qty = suggestedQty(product, leadTimeDays, dailyVelocity)
      if (qty > 0) {
        let urgency: RestockUrgency = 'preventivo'
        if (isOutOfStock || (daysRemaining !== null && daysRemaining <= leadTimeDays)) {
          urgency = 'critico'
        } else if (isBelowMin || (daysRemaining !== null && daysRemaining <= leadTimeDays * 1.8)) {
          urgency = 'urgente'
        }

        // Si es Top Seller y tiene urgencia crítica o urgente, priorizar aún más
        suggestions.push({
          product,
          suggestedQty: qty,
          lineTotal: round2(qty * (product.cost || 0)),
          dailyVelocity,
          leadTimeDays,
          daysRemaining,
          urgency,
          supplierName: supplier?.name,
          supplierPhone: supplier?.phone,
          supplierContact: supplier?.contact,
          soldIn30Days,
          isTopSeller,
          isOutOfStock,
          isBelowMin,
        })
      }
    }
  }

  // Ordenar: primero los críticos y más vendidos, luego por días restantes
  const urgencyWeight: Record<RestockUrgency, number> = { critico: 0, urgente: 1, preventivo: 2 }
  return suggestions.sort((a, b) => {
    // Si uno es Top Seller y el otro no con misma urgencia, priorizar Top Seller
    const diff = urgencyWeight[a.urgency] - urgencyWeight[b.urgency]
    if (diff !== 0) return diff
    if (a.isTopSeller !== b.isTopSeller) return a.isTopSeller ? -1 : 1
    return (a.daysRemaining ?? 999) - (b.daysRemaining ?? 999)
  })
}

export interface ReceivedItemInput {
  productId: string
  receivedQty: number
  unitCost?: number
}

export async function receiveOrderWithScan(
  orderId: string,
  receivedItems: ReceivedItemInput[],
  options?: {
    closeRemaining?: boolean
    notes?: string
  },
): Promise<{ purchase: Purchase | null; order: PurchaseOrder; fullyCompleted: boolean }> {
  const order = await db.purchaseOrders.get(orderId)
  if (!order) throw new Error('Orden de compra no encontrada')
  if (order.status === 'cancelada' || order.status === 'comprada') {
    throw new Error('Esta orden ya fue cerrada o cancelada')
  }

  const itemsWithQty = receivedItems.filter((i) => i.receivedQty > 0)
  if (itemsWithQty.length === 0) {
    throw new Error('No se ha recibido ninguna cantidad de producto')
  }

  const now = Date.now()
  let createdPurchase: Purchase | null = null
  let updatedOrder!: PurchaseOrder

  await db.transaction(
    'rw',
    [db.purchaseOrders, db.purchases, db.products, db.stockMovements],
    async () => {
      const purchaseLines: PurchaseItem[] = []

      // Actualizar cada producto recibido
      for (const rec of itemsWithQty) {
        const prod = await db.products.get(rec.productId)
        if (!prod) continue

        const effectiveCost = rec.unitCost && rec.unitCost > 0 ? rec.unitCost : prod.cost || 0
        const lineTotal = round2(rec.receivedQty * effectiveCost)

        // 1. Agregar a la línea de compra
        purchaseLines.push({
          productId: prod.id,
          name: prod.name,
          unit: prod.unit,
          qty: rec.receivedQty,
          unitCost: effectiveCost,
          lineTotal,
        })

        // 2. Incrementar stock del producto y actualizar costo si cambió
        const nextStock = round2(prod.stock + rec.receivedQty)
        const patch: Partial<Product> = { stock: nextStock, updatedAt: now }
        if (rec.unitCost && rec.unitCost > 0 && Math.abs(rec.unitCost - prod.cost) > 0.001) {
          patch.cost = round2(rec.unitCost)
        }
        await db.products.update(prod.id, patch)

        // 3. Registrar StockMovement tipo compra
        await db.stockMovements.add({
          id: uid(),
          date: now,
          type: 'compra',
          productId: prod.id,
          productName: prod.name,
          unit: prod.unit,
          qty: rec.receivedQty,
          cost: effectiveCost,
          totalCost: lineTotal,
          note: `Recepción escáner orden ${order.folio ? `OC-${order.folio}` : order.id.slice(0, 8)}`,
          refId: order.id,
        })
      }

      // Crear el registro de compra formal si hubo productos recibidos
      if (purchaseLines.length > 0) {
        const totalPurchase = round2(purchaseLines.reduce((s, i) => s + i.lineTotal, 0))
        createdPurchase = {
          id: uid(),
          date: now,
          supplierId: order.supplierId,
          supplierName: order.supplierName,
          items: purchaseLines,
          total: totalPurchase,
          notes: options?.notes || `Recepción de orden ${order.folio ? `OC-${order.folio}` : order.id.slice(0, 8)}`,
        }
        await db.purchases.add(createdPurchase)
      }

      // Actualizar las cantidades recibidas en la orden
      const updatedItems = order.items.map((it) => {
        const matching = itemsWithQty.find((r) => r.productId === it.productId)
        const addQty = matching ? matching.receivedQty : 0
        const prevReceived = it.receivedQty || 0
        return {
          ...it,
          receivedQty: round2(prevReceived + addQty),
          unitCost: matching?.unitCost && matching.unitCost > 0 ? matching.unitCost : it.unitCost,
        }
      })

      // Determinar si la orden quedó completa
      const isComplete = updatedItems.every((it) => (it.receivedQty || 0) >= it.qty)
      const nextStatus: OrderStatus = isComplete || options?.closeRemaining ? 'comprada' : 'parcial'

      updatedOrder = {
        ...order,
        items: updatedItems,
        status: nextStatus,
        receivedAt: now,
        updatedAt: now,
      }
      await db.purchaseOrders.put(updatedOrder)
    },
  )

  notifyLocalChange()
  return {
    purchase: createdPurchase,
    order: updatedOrder,
    fullyCompleted: updatedOrder.status === 'comprada',
  }
}

export async function addCashEntry(entry: Omit<CashEntry, 'id'>): Promise<CashEntry> {
  const full: CashEntry = { id: uid(), ...entry }
  await db.cashEntries.add(full)
  notifyLocalChange()
  return full
}

export async function deleteCashEntry(id: string): Promise<void> {
  const now = Date.now()
  await db.transaction('rw', [db.cashEntries, db.tombstones], async () => {
    await db.cashEntries.delete(id)
    await markDeleted('cashEntries', id, now)
  })
  notifyLocalChange()
}

export async function cashSummary() {
  const [entries, sales, purchases] = await Promise.all([
    db.cashEntries.toArray(),
    db.sales.toArray(),
    db.purchases.toArray(),
  ])
  const manualIn = entries
    .filter((e) => e.type === 'ingreso')
    .reduce((s, e) => s + e.amount, 0)
  const manualOut = entries
    .filter((e) => e.type === 'egreso')
    .reduce((s, e) => s + e.amount, 0)
  const salesTotal = sales.reduce((s, x) => s + x.total, 0)
  const purchasesTotal = purchases.reduce((s, x) => s + x.total, 0)
  return {
    entries,
    ingresos:
      round2(salesTotal + manualIn),
    egresos: round2(purchasesTotal + manualOut),
    saldo: round2(salesTotal + manualIn - purchasesTotal - manualOut),
    salesTotal: round2(salesTotal),
    purchasesTotal: round2(purchasesTotal),
  }
}

export async function getCurrentShift(): Promise<CashShift | null> {
  const openShifts = await db.cashShifts.where('status').equals('abierto').toArray()
  if (openShifts.length === 0) return null
  return openShifts.sort((a, b) => b.openedAt - a.openedAt)[0]
}

export async function openCashShift({
  initialCash,
  cashierName,
}: {
  initialCash: number
  cashierName?: string
}): Promise<CashShift> {
  const current = await getCurrentShift()
  if (current) {
    throw new Error('Ya existe un turno de caja abierto')
  }
  const now = Date.now()
  const shift: CashShift = {
    id: uid(),
    openedAt: now,
    initialCash: round2(initialCash),
    status: 'abierto',
    openedBy: cashierName?.trim() || undefined,
    updatedAt: now,
  }
  await db.transaction('rw', [db.cashShifts, db.cashEntries], async () => {
    await db.cashShifts.add(shift)
    await db.cashEntries.add({
      id: uid(),
      date: now,
      type: 'ingreso',
      concept: 'Fondo inicial de caja',
      subCategory: 'fondo_inicial',
      amount: round2(initialCash),
      shiftId: shift.id,
      updatedAt: now,
    })
  })
  notifyLocalChange()
  return shift
}

export interface ShiftMetrics {
  shift: CashShift
  cashSales: number
  cardSales: number
  transferSales: number
  totalSales: number
  salesCount: number
  incomesCash: number
  expensesCash: number
  expensesOperativos: number
  expensesProveedores: number
  expensesRetiroSeguro: number
  expectedCash: number
  entries: CashEntry[]
}

export async function getShiftMetrics(shift: CashShift): Promise<ShiftMetrics> {
  const from = shift.openedAt
  const to = shift.closedAt ?? Date.now()

  const [allSales, allEntries] = await Promise.all([
    db.sales.where('date').between(from, to, true, true).toArray(),
    db.cashEntries.where('date').between(from, to, true, true).toArray(),
  ])

  let cashSales = 0
  let cardSales = 0
  let transferSales = 0

  for (const s of allSales) {
    for (const p of s.payments) {
      if (p.type === 'efectivo') cashSales += p.amount
      else if (p.type === 'tarjeta') cardSales += p.amount
      else if (p.type === 'transferencia') transferSales += p.amount
    }
  }

  cashSales = round2(cashSales)
  cardSales = round2(cardSales)
  transferSales = round2(transferSales)
  const totalSales = round2(cashSales + cardSales + transferSales)

  const incomesCash = round2(
    allEntries
      .filter((e) => e.type === 'ingreso' && e.subCategory !== 'fondo_inicial')
      .reduce((s, e) => s + e.amount, 0),
  )

  let expensesOperativos = 0
  let expensesProveedores = 0
  let expensesRetiroSeguro = 0
  let expensesOtros = 0

  for (const e of allEntries) {
    if (e.type === 'egreso') {
      if (e.subCategory === 'operativo') expensesOperativos += e.amount
      else if (e.subCategory === 'proveedor') expensesProveedores += e.amount
      else if (e.subCategory === 'retiro_seguro') expensesRetiroSeguro += e.amount
      else expensesOtros += e.amount
    }
  }

  expensesOperativos = round2(expensesOperativos)
  expensesProveedores = round2(expensesProveedores)
  expensesRetiroSeguro = round2(expensesRetiroSeguro)
  expensesOtros = round2(expensesOtros)
  const expensesCash = round2(expensesOperativos + expensesProveedores + expensesRetiroSeguro + expensesOtros)

  const expectedCash = round2(shift.initialCash + cashSales + incomesCash - expensesCash)

  return {
    shift,
    cashSales,
    cardSales,
    transferSales,
    totalSales,
    salesCount: allSales.length,
    incomesCash,
    expensesCash,
    expensesOperativos,
    expensesProveedores,
    expensesRetiroSeguro,
    expectedCash,
    entries: allEntries,
  }
}

export async function closeCashShift(
  shiftId: string,
  {
    actualCash,
    notes,
    cashierName,
  }: {
    actualCash: number
    notes?: string
    cashierName?: string
  },
): Promise<CashShift> {
  const shift = await db.cashShifts.get(shiftId)
  if (!shift) throw new Error('Turno no encontrado')
  if (shift.status === 'cerrado') throw new Error('El turno ya está cerrado')

  const now = Date.now()
  const metrics = await getShiftMetrics(shift)
  const actual = round2(actualCash)
  const diff = round2(actual - metrics.expectedCash)

  const summary: ShiftSalesSummary = {
    cashSales: metrics.cashSales,
    cardSales: metrics.cardSales,
    transferSales: metrics.transferSales,
    totalSales: metrics.totalSales,
    salesCount: metrics.salesCount,
    expensesCash: metrics.expensesCash,
    expensesOperativos: metrics.expensesOperativos,
    expensesProveedores: metrics.expensesProveedores,
    expensesRetiroSeguro: metrics.expensesRetiroSeguro,
    incomesCash: metrics.incomesCash,
  }

  const updated: CashShift = {
    ...shift,
    closedAt: now,
    status: 'cerrado',
    closedBy: cashierName?.trim() || undefined,
    expectedCash: metrics.expectedCash,
    actualCash: actual,
    difference: diff,
    notes: notes?.trim() || undefined,
    summary,
    updatedAt: now,
  }

  await db.cashShifts.put(updated)
  notifyLocalChange()
  return updated
}

export async function exportBackup(): Promise<Backup> {
  const [categories, suppliers, containers, products, sales, purchases, purchaseOrders, stockMovements, cashEntries, cashShifts] =
    await Promise.all([
      db.categories.toArray(),
      db.suppliers.toArray(),
      db.containers.toArray(),
      db.products.toArray(),
      db.sales.toArray(),
      db.purchases.toArray(),
      db.purchaseOrders.toArray(),
      db.stockMovements.toArray(),
      db.cashEntries.toArray(),
      db.cashShifts.toArray(),
    ])
  return {
    version: 2,
    exportedAt: Date.now(),
    categories,
    suppliers,
    containers,
    products,
    sales,
    purchases,
    purchaseOrders,
    stockMovements,
    cashEntries,
    cashShifts,
  }
}

export async function restoreBackup(data: Backup): Promise<void> {
  await db.transaction(
    'rw',
    [
      db.categories,
      db.suppliers,
      db.containers,
      db.products,
      db.sales,
      db.purchases,
      db.purchaseOrders,
      db.stockMovements,
      db.cashEntries,
      db.cashShifts,
    ],
    async () => {
      await Promise.all([
        db.categories.clear(),
        db.suppliers.clear(),
        db.containers.clear(),
        db.products.clear(),
        db.sales.clear(),
        db.purchases.clear(),
        db.purchaseOrders.clear(),
        db.stockMovements.clear(),
        db.cashEntries.clear(),
        db.cashShifts.clear(),
      ])
      await Promise.all([
        db.categories.bulkAdd(data.categories),
        db.suppliers.bulkAdd(data.suppliers),
        data.containers ? db.containers.bulkAdd(data.containers) : Promise.resolve(),
        db.products.bulkAdd(data.products),
        db.sales.bulkAdd(data.sales),
        db.purchases.bulkAdd(data.purchases),
        db.purchaseOrders.bulkAdd(data.purchaseOrders),
        db.stockMovements.bulkAdd(data.stockMovements),
        data.cashEntries ? db.cashEntries.bulkAdd(data.cashEntries) : Promise.resolve(),
        data.cashShifts ? db.cashShifts.bulkAdd(data.cashShifts) : Promise.resolve(),
      ])
    },
  )
  notifyLocalChange()
}

export interface FractionalStockDiscrepancy {
  product: Product
  currentStock: number
  suggestedStock: number
  unit: Unit
  litersCurrent: number
  litersSuggested: number
  reason: string
}

export async function detectFractionalDiscrepancies(): Promise<FractionalStockDiscrepancy[]> {
  const products = await db.products.toArray()
  const list: FractionalStockDiscrepancy[] = []

  for (const p of products) {
    if (!p.fractional && !isLiquid(p.unit)) continue
    const stock = p.stock ?? 0
    if (stock <= 0) continue

    const isWhole = Math.abs(stock - Math.round(stock)) < 1e-4
    if (isWhole) continue

    const factor = unitFactor(p.unit) // 19 para cubeta, 4 para galon, 1 para litro
    const totalLiters = stock * factor

    if (p.unit === 'galon') {
      const wholeGal = Math.floor(stock)
      const remGal = stock - wholeGal
      let suggestedStock = stock
      let reason = ''

      // Si el residuo está cerca de 0.8 (ej. 0.76 a 0.84), venía del error de medio galón (0.5)
      if (remGal >= 0.75 && remGal <= 0.85) {
        suggestedStock = wholeGal + 0.5
        reason = 'Ajuste de residuo (0.8 → ½ galón / 2 L)'
      } else {
        // Alinear a cuartos de litro limpios
        const litersRounded = Math.round(totalLiters * 4) / 4
        const galRounded = round2(litersRounded / 4)
        if (Math.abs(galRounded - stock) > 0.01) {
          suggestedStock = galRounded
          reason = `Alinear a fracciones limpias (${litersRounded} L)`
        }
      }

      if (suggestedStock !== stock) {
        list.push({
          product: p,
          currentStock: round2(stock),
          suggestedStock: round2(suggestedStock),
          unit: p.unit,
          litersCurrent: round2(totalLiters),
          litersSuggested: round2(suggestedStock * 4),
          reason,
        })
      }
    } else if (p.unit === 'cubeta') {
      const wholeCub = Math.floor(stock)
      const remCub = stock - wholeCub
      const remLiters = remCub * 19
      // Redondear a litros o medios litros limpios (ej. 17 L, 16.5 L)
      const roundLiters = Math.round(remLiters * 2) / 2
      const newStock = round2(wholeCub + roundLiters / 19)
      if (Math.abs(newStock - stock) > 0.005) {
        list.push({
          product: p,
          currentStock: round2(stock),
          suggestedStock: newStock,
          unit: p.unit,
          litersCurrent: round2(totalLiters),
          litersSuggested: round2(wholeCub * 19 + roundLiters),
          reason: `Alinear litros de cubeta (${roundLiters} L restantes)`,
        })
      }
    } else if (p.unit === 'litro') {
      const litersRounded = Math.round(stock * 4) / 4
      if (Math.abs(litersRounded - stock) > 0.01) {
        list.push({
          product: p,
          currentStock: round2(stock),
          suggestedStock: litersRounded,
          unit: p.unit,
          litersCurrent: round2(stock),
          litersSuggested: round2(litersRounded),
          reason: `Alinear a cuartos de litro (${litersRounded} L)`,
        })
      }
    }
  }

  return list
}

export async function applyFractionalAdjustment(
  items: { productId: string; newStock: number; reason?: string }[],
): Promise<number> {
  const now = Date.now()
  let count = 0
  await db.transaction('rw', [db.products, db.stockMovements], async () => {
    for (const it of items) {
      const p = await db.products.get(it.productId)
      if (!p) continue
      const delta = round2(it.newStock - p.stock)
      if (delta === 0) continue
      await db.products.update(it.productId, { stock: round2(it.newStock), updatedAt: now })
      await db.stockMovements.add({
        id: uid(),
        date: now,
        type: 'ajuste',
        productId: p.id,
        productName: p.name,
        unit: p.unit,
        qty: delta,
        note: it.reason ?? 'Ajuste de stock fraccionario',
      })
      count++
    }
  })
  if (count > 0) notifyLocalChange()
  return count
}

/** Asocia un código de proveedor (`purchaseCode`) a un producto existente tras corroboración humana. */
export async function linkProductPurchaseCode(productId: string, purchaseCode: string): Promise<void> {
  const clean = purchaseCode.trim()
  if (!clean) return
  await db.products.update(productId, { purchaseCode: clean, updatedAt: Date.now() })
  notifyLocalChange()
}

/** Alta rápida de un producto nuevo desde la revisión de factura. */
export async function quickCreateProduct(
  input: Omit<Product, 'id' | 'updatedAt'>,
): Promise<Product> {
  const product: Product = {
    ...input,
    id: uid(),
    updatedAt: Date.now(),
  }
  await db.products.add(product)
  notifyLocalChange()
  return product
}

