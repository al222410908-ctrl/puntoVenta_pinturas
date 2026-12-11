import { useMemo, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import {
  Camera,
  CheckCircle2,
  AlertTriangle,
  Link2,
  Plus,
  Ban,
  ScanLine,
  Sparkles,
  ArrowRight,
  Minus,
  Loader2,
  PackageCheck,
} from 'lucide-react'
import { toast } from 'sonner'
import type { Product, PurchaseItem, Unit } from '../types'
import { db } from '../db/db'
import {
  linkProductPurchaseCode,
  quickCreateProduct,
  registerPurchase,
} from '../db/repos'
import { cleanCode, compressInvoiceImage, matchInvoiceItems, normalizeAiUnit, parseInvoiceWithAi, type InvoiceReviewRow } from '../lib/invoiceAi'
import { loadScannerSettings, useBarcodeScanner } from '../lib/scanner'
import { sound } from '../lib/sound'
import { UNITS, FRACTIONAL_UNITS } from '../lib/units'
import { formatMoney, matchesSearch, round2 } from '../lib/utils'
import { Button, Modal } from './ui'

type Phase = 'upload' | 'review' | 'count'

export function InvoiceAiReceptionModal({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  const products = useLiveQuery(() => db.products.toArray(), []) ?? []
  const suppliers = useLiveQuery(() => db.suppliers.toArray(), []) ?? []

  const [phase, setPhase] = useState<Phase>('upload')
  const [previewUrl, setPreviewUrl] = useState<string>('')
  const [analyzing, setAnalyzing] = useState(false)
  const [supplierName, setSupplierName] = useState('')
  const [invoiceFolio, setInvoiceFolio] = useState('')
  const [selectedSupplierId, setSelectedSupplierId] = useState('')
  const [rows, setRows] = useState<InvoiceReviewRow[]>([])

  // Conteo con escáner / dictado
  const [scanInput, setScanInput] = useState('')
  const [unbilledScans, setUnbilledScans] = useState<{ key: string; name: string; code: string; qty: number }[]>([])
  const scanRef = useRef<HTMLInputElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const [saving, setSaving] = useState(false)
  const scannerCfg = useMemo(() => loadScannerSettings(), [])

  // Sub-estado para vincular manualmente o crear producto nuevo
  const [linkingRowId, setLinkingRowId] = useState<string | null>(null)
  const [linkSearch, setLinkSearch] = useState('')
  const [creatingRowId, setCreatingRowId] = useState<string | null>(null)
  const [newProdName, setNewProdName] = useState('')
  const [newProdPrice, setNewProdPrice] = useState('')
  const [newProdCost, setNewProdCost] = useState('')
  const [newProdUnit, setNewProdUnit] = useState<Unit>('pieza')
  const [newProdBarcode, setNewProdBarcode] = useState('')
  const [newProdCode, setNewProdCode] = useState('')

  const productMap = useMemo(() => {
    const m = new Map<string, Product>()
    for (const p of products) m.set(p.id, p)
    return m
  }, [products])

  const resetAll = () => {
    setPhase('upload')
    setPreviewUrl('')
    setAnalyzing(false)
    setSupplierName('')
    setInvoiceFolio('')
    setSelectedSupplierId('')
    setRows([])
    setScanInput('')
    setUnbilledScans([])
    setLinkingRowId(null)
    setCreatingRowId(null)
  }

  const handleClose = () => {
    resetAll()
    onClose()
  }

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return
    setAnalyzing(true)
    const toastId = toast.loading('Comprimiendo y analizando factura con IA…')
    try {
      const url = URL.createObjectURL(file)
      setPreviewUrl(url)
      const { base64, mimeType } = await compressInvoiceImage(file)
      const parsed = await parseInvoiceWithAi(base64, mimeType)

      if (!parsed.items || parsed.items.length === 0) {
        toast.error('No se detectaron productos en la imagen. Intenta con una foto más clara.', {
          id: toastId,
        })
        setAnalyzing(false)
        return
      }

      setSupplierName(parsed.supplierName)
      setInvoiceFolio(parsed.invoiceFolio)

      if (parsed.supplierName) {
        const sup = suppliers.find((s) => matchesSearch(parsed.supplierName, s.name))
        if (sup) setSelectedSupplierId(sup.id)
      }

      const matched = matchInvoiceItems(parsed.items, products)
      setRows(matched)
      setPhase('review')
      toast.success(`Se extrajeron ${parsed.items.length} renglones de la factura`, {
        id: toastId,
      })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al analizar la factura', {
        id: toastId,
      })
    } finally {
      setAnalyzing(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const updateRow = (rowId: string, patch: Partial<InvoiceReviewRow>) => {
    setRows((prev) => prev.map((r) => (r.rowId === rowId ? { ...r, ...patch } : r)))
  }

  const activeRows = useMemo(() => rows.filter((r) => !r.ignored), [rows])
  const pendingReviewCount = useMemo(
    () => activeRows.filter((r) => !r.confirmed || !r.matchedProductId).length,
    [activeRows],
  )

  const openQuickCreate = (r: InvoiceReviewRow) => {
    setLinkingRowId(null)
    setCreatingRowId(r.rowId)
    setNewProdName(r.raw.description)
    setNewProdCost(r.raw.unitCost > 0 ? String(r.raw.unitCost) : '')
    setNewProdPrice('')
    setNewProdUnit(normalizeAiUnit(r.raw.unit))
    setNewProdBarcode('')
    setNewProdCode(r.raw.code)
  }

  const handleSaveNewProduct = async (rowId: string) => {
    const name = newProdName.trim()
    const price = Math.max(0, Number(newProdPrice) || 0)
    const cost = Math.max(0, Number(newProdCost) || 0)
    if (!name) {
      toast.error('Escribe el nombre del producto')
      return
    }
    if (price <= 0) {
      toast.error('Escribe el precio de venta al público')
      return
    }
    try {
      const created = await quickCreateProduct({
        name,
        price,
        cost,
        unit: newProdUnit,
        fractional: FRACTIONAL_UNITS.includes(newProdUnit),
        stock: 0,
        minStock: 1,
        barcode: newProdBarcode.trim() || undefined,
        purchaseCode: newProdCode.trim() || undefined,
        supplierId: selectedSupplierId || undefined,
      })
      updateRow(rowId, {
        matchedProductId: created.id,
        confirmed: true,
        saveCodeToProduct: false,
      })
      setCreatingRowId(null)
      toast.success(`Producto "${created.name}" creado y vinculado`)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al crear producto')
    }
  }

  // Conteo físico por código dictado o pistola (soporta "12 36 1" o "12361*5")
  const handleScan = (val: string) => {
    const raw = val.trim()
    if (!raw) return
    const [codePart = '', qtyPart] = raw.split('*')
    const qtyToAdd = qtyPart ? Math.max(0.01, round2(Number(qtyPart) || 1)) : 1
    const q = cleanCode(codePart)
    if (!q) return

    const row = activeRows.find((r) => {
      const p = r.matchedProductId ? productMap.get(r.matchedProductId) : undefined
      const pc = cleanCode(p?.purchaseCode ?? '')
      const bc = cleanCode(p?.barcode ?? '')
      const aiCode = cleanCode(r.raw.code ?? '')
      const pName = cleanCode(p?.name ?? r.raw.description)
      return pc === q || bc === q || aiCode === q || pName.includes(q)
    })

    if (row) {
      const next = round2(row.receivedQty + qtyToAdd)
      updateRow(row.rowId, { receivedQty: next })
      const prod = row.matchedProductId ? productMap.get(row.matchedProductId) : undefined
      const label = prod?.name ?? row.raw.description
      if (next > row.raw.qty) {
        sound.beep(380, 0.12)
        toast.warning(`⚠️ ¡Sobrante! ${label}: ${next} de ${row.raw.qty} facturados`)
      } else if (next === row.raw.qty) {
        sound.beep(1150, 0.08)
        toast.success(`✅ ${label}: ¡Completo! (${next}/${row.raw.qty})`)
      } else {
        sound.beep(880, 0.05)
        toast.success(`+${qtyToAdd} ${label} (${next}/${row.raw.qty})`, { duration: 1500 })
      }
      setScanInput('')
    } else {
      // Buscar en el catálogo general para saber qué producto extra está pasando el repartidor
      const catalogProd = products.find(
        (p) => cleanCode(p.barcode ?? '') === q || cleanCode(p.purchaseCode ?? '') === q,
      )
      const extraKey = catalogProd ? catalogProd.id : q
      const extraName = catalogProd ? catalogProd.name : `Código ${codePart}`
      setUnbilledScans((prev) => {
        const idx = prev.findIndex((x) => x.key === extraKey)
        if (idx >= 0) {
          return prev.map((x, i) => (i === idx ? { ...x, qty: round2(x.qty + qtyToAdd) } : x))
        }
        return [...prev, { key: extraKey, name: extraName, code: codePart, qty: qtyToAdd }]
      })
      setScanInput('')
      sound.beep(300, 0.14)
      toast.error(`🚨 NO venía en la factura: ${extraName}`)
    }
    scanRef.current?.focus()
  }

  // Permitir pistolear en Fase 3 aunque el foco se haya salido del input
  useBarcodeScanner(
    (code) => {
      if (document.activeElement !== scanRef.current) {
        handleScan(code)
      }
    },
    open && phase === 'count' && scannerCfg.enabled,
    scannerCfg.suffix,
    false,
  )

  const missingItems = useMemo(
    () => activeRows.filter((r) => r.receivedQty < r.raw.qty),
    [activeRows],
  )
  const extraItems = useMemo(
    () => activeRows.filter((r) => r.receivedQty > r.raw.qty),
    [activeRows],
  )

  const handleConfirmEntry = async () => {
    const toReceive = activeRows.filter((r) => r.receivedQty > 0 && r.matchedProductId)
    if (toReceive.length === 0) {
      toast.error('Cuenta o escanea al menos 1 producto recibido antes de guardar')
      return
    }

    setSaving(true)
    try {
      // 1. Guardar purchaseCode en productos recién vinculados si el usuario lo marcó
      for (const r of activeRows) {
        if (r.saveCodeToProduct && r.matchedProductId && r.raw.code.trim()) {
          await linkProductPurchaseCode(r.matchedProductId, r.raw.code.trim())
        }
      }

      // 2. Construir PurchaseItem[] respetando la decisión de costo del usuario
      const purchaseItems: PurchaseItem[] = toReceive.map((r) => {
        const prod = productMap.get(r.matchedProductId!)!
        const unitCost =
          r.updateCost && r.raw.unitCost > 0 ? r.raw.unitCost : prod.cost
        return {
          productId: prod.id,
          name: prod.name,
          unit: prod.unit,
          qty: r.receivedQty,
          unitCost,
          lineTotal: round2(r.receivedQty * unitCost),
        }
      })

      const noteParts = [
        invoiceFolio ? `Factura ${invoiceFolio}` : 'Recepción con IA',
        supplierName ? `Prov: ${supplierName}` : '',
        missingItems.length > 0 ? `Faltantes: ${missingItems.length} renglones` : 'Completa',
      ].filter(Boolean)

      await registerPurchase(
        selectedSupplierId || undefined,
        purchaseItems,
        noteParts.join(' · '),
      )

      toast.success('Entrada al inventario guardada correctamente')
      handleClose()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al guardar la recepción')
    } finally {
      setSaving(false)
    }
  }

  if (!open) return null

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title="Recepción Inteligente de Factura (IA)"
      wide
    >
      <div className="space-y-4">
        {/* FASE 1: SUBIR O TOMAR FOTO */}
        {phase === 'upload' && (
          <div className="space-y-4">
            <div className="rounded-2xl border-2 border-dashed border-primary/30 bg-primary/5 p-6 text-center space-y-3 dark:bg-emerald-950/20">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-white shadow-sm">
                {analyzing ? (
                  <Loader2 className="h-6 w-6 animate-spin" />
                ) : (
                  <Camera className="h-6 w-6" />
                )}
              </div>
              <div>
                <h3 className="font-display text-base font-bold text-slate-900 dark:text-slate-100">
                  Toma foto o sube la factura del repartidor
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-md mx-auto">
                  La IA extraerá códigos, cantidades y descripciones para que solo
                  corrobores y pistolees lo que va bajando del camión.
                </p>
              </div>
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={(e) => void handleFileChange(e.target.files?.[0])}
              />
              <Button
                type="button"
                disabled={analyzing}
                onClick={() => fileRef.current?.click()}
                className="btn-primary inline-flex items-center gap-2 px-5 py-2.5"
              >
                <Sparkles className="h-4 w-4" />
                <span>{analyzing ? 'Analizando factura…' : 'Tomar Foto / Seleccionar Imagen'}</span>
              </Button>
            </div>
            {previewUrl && (
              <div className="flex justify-center">
                <img
                  src={previewUrl}
                  alt="Vista previa de factura"
                  className="max-h-48 rounded-xl border border-slate-200 dark:border-slate-700 object-contain"
                />
              </div>
            )}
          </div>
        )}

        {/* FASE 2: MESA DE REVISIÓN Y CORROBORACIÓN */}
        {phase === 'review' && (
          <div className="space-y-3">
            <div
              className={`flex flex-wrap items-center justify-between gap-2 rounded-xl p-3 border text-xs ${
                pendingReviewCount > 0
                  ? 'bg-amber-50/80 border-amber-300 dark:bg-amber-950/30 dark:border-amber-800'
                  : 'bg-emerald-50/80 border-emerald-300 dark:bg-emerald-950/30 dark:border-emerald-800'
              }`}
            >
              <div>
                <span className="font-bold text-slate-900 dark:text-slate-100 block">
                  {pendingReviewCount > 0
                    ? `Paso 1: Confirma primero estos ${pendingReviewCount} producto${pendingReviewCount === 1 ? '' : 's'} de arriba para pasar a pistolear`
                    : '✅ ¡Todo confirmado! Ya puedes pasar directo a pistolear'}
                </span>
                <p className="text-slate-600 dark:text-slate-300 mt-0.5">
                  {supplierName || 'Proveedor detectado'}
                  {invoiceFolio ? ` · Folio ${invoiceFolio}` : ''} · {activeRows.length} productos
                  {pendingReviewCount > 0 && ' · Los verdes de abajo ya coincidieron solos'}
                </p>
              </div>
              <span
                className={`px-2.5 py-1 rounded-full font-bold shrink-0 ${
                  pendingReviewCount === 0
                    ? 'bg-emerald-600 text-white'
                    : 'bg-amber-500 text-white'
                }`}
              >
                {pendingReviewCount === 0
                  ? '✅ Listo para pistolear'
                  : `⚠️ ${pendingReviewCount} por confirmar`}
              </span>
            </div>

            <div className="max-h-[380px] overflow-y-auto space-y-2 pr-1">
              {[...rows]
                .sort((a, b) => {
                  const pa = a.ignored ? 2 : !a.confirmed || !a.matchedProductId ? 0 : 1
                  const pb = b.ignored ? 2 : !b.confirmed || !b.matchedProductId ? 0 : 1
                  return pa - pb
                })
                .map((r) => {
                const matchedProd = r.matchedProductId
                  ? productMap.get(r.matchedProductId)
                  : undefined
                const suggestedProd = r.suggestedProductId
                  ? productMap.get(r.suggestedProductId)
                  : undefined

                if (r.ignored) {
                  return (
                    <div
                      key={r.rowId}
                      className="flex items-center justify-between rounded-xl border border-slate-200/70 bg-slate-50/50 px-3 py-2 text-xs text-slate-400 dark:border-slate-800 dark:bg-slate-900/40"
                    >
                      <span className="line-through truncate">
                        {r.raw.code ? `[${r.raw.code}] ` : ''}
                        {r.raw.description}
                      </span>
                      <button
                        type="button"
                        onClick={() => updateRow(r.rowId, { ignored: false })}
                        className="text-primary hover:underline font-semibold ml-2 shrink-0"
                      >
                        Restaurar
                      </button>
                    </div>
                  )
                }

                const costChanged =
                  matchedProd &&
                  r.raw.unitCost > 0 &&
                  Math.abs(r.raw.unitCost - matchedProd.cost) > 0.01

                return (
                  <div
                    key={r.rowId}
                    className={`rounded-xl border p-3 text-xs space-y-2 ${
                      r.confirmed && matchedProd
                        ? 'border-emerald-200 bg-emerald-50/40 dark:border-emerald-900/50 dark:bg-emerald-950/15'
                        : r.confidence === 'suggested'
                          ? 'border-amber-300 bg-amber-50/50 dark:border-amber-800 dark:bg-amber-950/20'
                          : 'border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {r.raw.code && (
                            <span className="font-mono font-bold px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-700 text-slate-800 dark:text-slate-100">
                              {r.raw.code}
                            </span>
                          )}
                          <span className="font-bold text-slate-800 dark:text-slate-100">
                            {r.raw.description}
                          </span>
                          <span className="text-slate-500">
                            ({r.raw.qty} {r.raw.unit}
                            {r.raw.unitCost > 0 ? ` · ${formatMoney(r.raw.unitCost)}` : ''})
                          </span>
                        </div>

                        {matchedProd && (
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-emerald-700 dark:text-emerald-400 font-semibold">
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                            <span>Catálogo: {matchedProd.name}</span>
                            {costChanged && (
                              <label className="inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] text-amber-900 dark:bg-amber-950/60 dark:text-amber-300 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={r.updateCost}
                                  onChange={(e) =>
                                    updateRow(r.rowId, { updateCost: e.target.checked })
                                  }
                                />
                                <span>
                                  Actualizar costo ({formatMoney(matchedProd.cost)} →{' '}
                                  {formatMoney(r.raw.unitCost)})
                                </span>
                              </label>
                            )}
                          </div>
                        )}

                        {!matchedProd && suggestedProd && (
                          <div className="mt-1.5 flex flex-wrap items-center gap-2">
                            <span className="inline-flex items-center gap-1 text-amber-800 dark:text-amber-300 font-semibold">
                              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                              ¿Es "{suggestedProd.name}"?
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                updateRow(r.rowId, {
                                  matchedProductId: suggestedProd.id,
                                  confirmed: true,
                                })
                              }
                              className="px-2 py-0.5 rounded-lg bg-emerald-600 text-white font-bold hover:bg-emerald-700"
                            >
                              ✓ Sí, confirmar
                            </button>
                            {r.raw.code && (
                              <label className="inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-300">
                                <input
                                  type="checkbox"
                                  checked={r.saveCodeToProduct}
                                  onChange={(e) =>
                                    updateRow(r.rowId, { saveCodeToProduct: e.target.checked })
                                  }
                                />
                                <span>Guardar clave {r.raw.code}</span>
                              </label>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setCreatingRowId(null)
                            setLinkingRowId(linkingRowId === r.rowId ? null : r.rowId)
                            setLinkSearch('')
                          }}
                          className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 font-semibold flex items-center gap-1"
                        >
                          <Link2 className="h-3 w-3" />
                          <span>{matchedProd ? 'Cambiar' : 'Vincular'}</span>
                        </button>
                        {!matchedProd && (
                          <button
                            type="button"
                            onClick={() => openQuickCreate(r)}
                            className="px-2 py-1 rounded-lg bg-primary text-white font-semibold hover:bg-primary-700 flex items-center gap-1"
                          >
                            <Plus className="h-3 w-3" />
                            <span>Crear</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => updateRow(r.rowId, { ignored: true })}
                          className="p-1 rounded-lg text-slate-400 hover:text-red-500"
                          title="Ignorar renglón (no es mercancía)"
                        >
                          <Ban className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Buscador para vincular producto manualmente */}
                    {linkingRowId === r.rowId && (
                      <div className="mt-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 p-2 space-y-1.5">
                        <input
                          autoFocus
                          type="text"
                          value={linkSearch}
                          onChange={(e) => setLinkSearch(e.target.value)}
                          placeholder="Buscar producto en tu catálogo…"
                          className="input h-8 text-xs w-full"
                        />
                        <div className="max-h-32 overflow-y-auto divide-y divide-slate-200/60 dark:divide-slate-700">
                          {products
                            .filter((p) =>
                              matchesSearch(linkSearch, [p.name, p.barcode, p.purchaseCode]),
                            )
                            .slice(0, 8)
                            .map((p) => (
                              <button
                                key={p.id}
                                type="button"
                                onClick={() => {
                                  updateRow(r.rowId, {
                                    matchedProductId: p.id,
                                    confirmed: true,
                                    saveCodeToProduct: Boolean(r.raw.code.trim()),
                                  })
                                  setLinkingRowId(null)
                                }}
                                className="w-full text-left px-2 py-1.5 hover:bg-primary/10 rounded flex items-center justify-between"
                              >
                                <span className="font-medium text-slate-800 dark:text-slate-100 truncate">
                                  {p.name}
                                </span>
                                <span className="text-[10px] text-slate-400 font-mono ml-2">
                                  {p.purchaseCode || p.barcode || ''}
                                </span>
                              </button>
                            ))}
                        </div>
                      </div>
                    )}

                    {/* Formulario Alta Exprés de producto nuevo */}
                    {creatingRowId === r.rowId && (
                      <div className="mt-2 rounded-lg border border-primary/30 bg-primary/5 dark:bg-emerald-950/20 p-2.5 space-y-2">
                        <p className="font-bold text-primary dark:text-emerald-400">
                          Alta Exprés de Producto Nuevo
                        </p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <input
                            type="text"
                            value={newProdName}
                            onChange={(e) => setNewProdName(e.target.value)}
                            placeholder="Nombre del producto *"
                            className="input h-8 text-xs sm:col-span-2"
                          />
                          <input
                            type="number"
                            min="0"
                            step="any"
                            value={newProdPrice}
                            onChange={(e) => setNewProdPrice(e.target.value)}
                            placeholder="Precio de venta ($) *"
                            className="input h-8 text-xs"
                          />
                          <input
                            type="number"
                            min="0"
                            step="any"
                            value={newProdCost}
                            onChange={(e) => setNewProdCost(e.target.value)}
                            placeholder="Costo unitario ($)"
                            className="input h-8 text-xs"
                          />
                          <select
                            value={newProdUnit}
                            onChange={(e) => setNewProdUnit(e.target.value as Unit)}
                            className="input h-8 text-xs"
                          >
                            {UNITS.map((u) => (
                              <option key={u.value} value={u.value}>
                                {u.label}
                              </option>
                            ))}
                          </select>
                          <input
                            type="text"
                            value={newProdBarcode}
                            onChange={(e) => setNewProdBarcode(e.target.value)}
                            placeholder="Código de barras (opcional)"
                            className="input h-8 text-xs font-mono"
                          />
                        </div>
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setCreatingRowId(null)}
                            className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-xs"
                          >
                            Cancelar
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleSaveNewProduct(r.rowId)}
                            className="px-3 py-1 rounded-lg bg-primary text-white font-bold text-xs"
                          >
                            Guardar y Vincular
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>

            <div className="flex justify-between items-center pt-2 border-t border-slate-200 dark:border-slate-800">
              <Button type="button" className="btn-secondary" onClick={resetAll}>
                Otra Foto
              </Button>
              <Button
                type="button"
                disabled={pendingReviewCount > 0 || activeRows.length === 0}
                onClick={() => {
                  setPhase('count')
                  setTimeout(() => scanRef.current?.focus(), 100)
                }}
                className="btn-primary flex items-center gap-1.5 disabled:opacity-40"
              >
                <span>Pasar a Pistolear / Contar</span>
                <ArrowRight className="h-4 w-4" />
              </Button>
            </div>
          </div>
        )}

        {/* FASE 3: CONTEO FÍSICO + DETECCIÓN DE FALTANTES Y SOBRANTES */}
        {phase === 'count' && (
          <div className="space-y-3">
            <div className="relative">
              <ScanLine className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <input
                ref={scanRef}
                autoFocus
                type="text"
                value={scanInput}
                onChange={(e) => setScanInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    handleScan(scanInput)
                  }
                }}
                placeholder="Pistolea código o dicta clave (ej. 12 36 1 ó 12361*5)…"
                className="input pl-9 pr-3 w-full font-mono text-sm"
              />
            </div>

            <div className="max-h-[300px] overflow-y-auto space-y-1.5 pr-1">
              {[...activeRows]
                .sort((a, b) => {
                  const q = cleanCode(scanInput.split('*')[0] ?? '')
                  if (!q) return 0
                  const pa = a.matchedProductId ? productMap.get(a.matchedProductId) : undefined
                  const pb = b.matchedProductId ? productMap.get(b.matchedProductId) : undefined
                  const ma =
                    cleanCode(pa?.purchaseCode ?? '').includes(q) ||
                    cleanCode(pa?.barcode ?? '').includes(q) ||
                    cleanCode(pa?.name ?? a.raw.description).includes(q)
                  const mb =
                    cleanCode(pb?.purchaseCode ?? '').includes(q) ||
                    cleanCode(pb?.barcode ?? '').includes(q) ||
                    cleanCode(pb?.name ?? b.raw.description).includes(q)
                  return Number(mb) - Number(ma)
                })
                .map((r) => {
                  const prod = r.matchedProductId ? productMap.get(r.matchedProductId) : undefined
                  const isExact = r.receivedQty === r.raw.qty
                  const isOver = r.receivedQty > r.raw.qty

                  return (
                    <div
                      key={r.rowId}
                      className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${
                        isOver
                          ? 'border-rose-300 bg-rose-50/70 dark:border-rose-900/50 dark:bg-rose-950/20'
                          : isExact
                            ? 'border-emerald-200 bg-emerald-50/60 dark:border-emerald-900/50 dark:bg-emerald-950/20'
                            : 'border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <p className="font-bold text-slate-800 dark:text-slate-100 truncate">
                          {prod?.name ?? r.raw.description}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {prod?.purchaseCode ? `Ref: ${prod.purchaseCode} · ` : ''}
                          Factura: <strong>{r.raw.qty}</strong>
                          {isOver && (
                            <span className="ml-1.5 font-bold text-rose-600 dark:text-rose-400">
                              (+{round2(r.receivedQty - r.raw.qty)} de más)
                            </span>
                          )}
                        </p>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            updateRow(r.rowId, {
                              receivedQty: Math.max(0, round2(r.receivedQty - 1)),
                            })
                          }
                          className="h-7 w-7 rounded bg-slate-100 dark:bg-slate-800 flex items-center justify-center"
                        >
                          <Minus className="h-3.5 w-3.5" />
                        </button>
                        <span className="w-14 text-center font-mono font-bold">
                          {r.receivedQty} / {r.raw.qty}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            updateRow(r.rowId, {
                              receivedQty: round2(r.receivedQty + 1),
                            })
                          }
                          className="h-7 w-7 rounded bg-slate-100 dark:bg-slate-800 flex items-center justify-center"
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  )
                })}
            </div>

            {/* Barra resumen en vivo */}
            <div className="grid grid-cols-3 gap-2 text-center text-[11px] font-bold">
              <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/50 py-1.5 text-emerald-800 dark:text-emerald-300">
                ✅ Completos: {activeRows.filter((r) => r.receivedQty === r.raw.qty).length}/{activeRows.length}
              </div>
              <div className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 py-1.5 text-amber-800 dark:text-amber-300">
                ❌ Faltantes: {missingItems.length}
              </div>
              <div className="rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/50 py-1.5 text-rose-700 dark:text-rose-300">
                ⚠️ Sobrantes: {extraItems.length + unbilledScans.length}
              </div>
            </div>

            {/* Alerta clara de Faltantes / Sobrantes / Cuadre */}
            {missingItems.length === 0 && extraItems.length === 0 && unbilledScans.length === 0 ? (
              <div className="rounded-xl border border-emerald-300 bg-emerald-50/80 dark:border-emerald-800 dark:bg-emerald-950/30 p-3 text-xs font-bold text-emerald-800 dark:text-emerald-300 text-center">
                ✅ ¡Factura 100% cuadrada! Todo lo facturado llegó completo y sin sobrantes.
              </div>
            ) : (
              <div className="rounded-xl border border-amber-300/80 bg-amber-50/70 dark:border-amber-800 dark:bg-amber-950/30 p-3 text-xs space-y-1.5">
                {missingItems.length > 0 && (
                  <p className="font-bold text-amber-900 dark:text-amber-300">
                    ❌ Faltan por entregar ({missingItems.length}):{' '}
                    <span className="font-normal">
                      {missingItems
                        .map(
                          (m) =>
                            `${round2(m.raw.qty - m.receivedQty)}× ${
                              (m.matchedProductId && productMap.get(m.matchedProductId)?.name) ||
                              m.raw.description
                            }`,
                        )
                        .join(', ')}
                    </span>
                  </p>
                )}
                {extraItems.length > 0 && (
                  <p className="font-bold text-rose-700 dark:text-rose-300">
                    ⚠️ Sobrantes de la factura ({extraItems.length}):{' '}
                    <span className="font-normal">
                      {extraItems
                        .map(
                          (m) =>
                            `+${round2(m.receivedQty - m.raw.qty)}× ${
                              (m.matchedProductId && productMap.get(m.matchedProductId)?.name) ||
                              m.raw.description
                            }`,
                        )
                        .join(', ')}
                    </span>
                  </p>
                )}
                {unbilledScans.length > 0 && (
                  <p className="font-bold text-rose-700 dark:text-rose-300">
                    🚨 Escaneados que NO venían en la factura ({unbilledScans.length}):{' '}
                    <span className="font-normal">
                      {unbilledScans.map((u) => `${u.qty}× ${u.name}`).join(', ')}
                    </span>
                  </p>
                )}
              </div>
            )}

            <div className="flex justify-between items-center pt-2 border-t border-slate-200 dark:border-slate-800">
              <Button type="button" className="btn-secondary" onClick={() => setPhase('review')}>
                Volver a Revisión
              </Button>
              <Button
                type="button"
                disabled={saving}
                onClick={() => void handleConfirmEntry()}
                className="btn-primary flex items-center gap-1.5"
              >
                <PackageCheck className="h-4 w-4" />
                <span>{saving ? 'Guardando…' : 'Confirmar Entrada al Inventario'}</span>
              </Button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}
