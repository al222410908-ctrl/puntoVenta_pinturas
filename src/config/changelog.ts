import { APP_VERSION } from './version'

export interface NovedadVersion {
  categoria: 'Novedad' | 'Mejora' | 'Seguridad' | 'Operación'
  titulo: string
  descripcion: string
  badge?: string
  color: 'emerald' | 'amber' | 'blue' | 'purple' | 'rose'
  iconoTipo?: 'sparkles' | 'shield' | 'layers' | 'truck' | 'layout' | 'printer'
}

export interface ReleaseNotes {
  version: string
  fecha: string
  titulo: string
  subtitulo: string
  novedades: NovedadVersion[]
}

export const HISTORIAL_VERSIONES: ReleaseNotes[] = [
  {
    version: 'v2.8.0',
    fecha: 'Noviembre 2026',
    titulo: '¡Facturas con Foto e IA, Escáner Sin Barreras & Clavos por Pesos!',
    subtitulo:
      'Recibe mercancía tomando una foto a la factura del repartidor, escanea productos desde cualquier pantalla sin borrar tu búsqueda y vende productos por kilo calculando el gramaje por pesos.',
    novedades: [
      {
        categoria: 'Novedad',
        titulo: 'Lector de Facturas con Foto (IA) en Resurtir',
        descripcion:
          'Toma foto a la nota del repartidor, corrobora los productos de forma segura, pistolea lo que llega y detecta al instante qué faltó o qué llegó de más.',
        badge: 'Resurtir con IA',
        color: 'emerald',
        iconoTipo: 'sparkles',
      },
      {
        categoria: 'Mejora',
        titulo: 'Escáner Inteligente desde Cualquier Pantalla',
        descripcion:
          'Ahora puedes pistolear un producto aunque estés en Ajustes o tengas texto escrito en el buscador (ej. "tinnher"); te lleva directo a Venta y lo agrega solo.',
        badge: 'Mostrador Ágil',
        color: 'blue',
        iconoTipo: 'layers',
      },
      {
        categoria: 'Operación',
        titulo: 'Imprimir y Cerrar Ticket con [Enter] / [Esc]',
        descripcion:
          'En el comprobante de venta, presiona [Enter] para imprimir el ticket y cerrar al instante, o [Esc] para cerrar y seguir vendiendo.',
        badge: 'Atajos de Caja',
        color: 'purple',
        iconoTipo: 'printer',
      },
      {
        categoria: 'Novedad',
        titulo: 'Venta por Pesos ($) con Gramaje Automático',
        descripcion:
          'En productos por kilo (como clavos), escribe cuánto dinero pide el cliente (ej. $50) y el sistema calcula exactamente cuántos gramos debes pesar.',
        badge: 'Granel y Clavos',
        color: 'amber',
        iconoTipo: 'layout',
      },
    ],
  },
  {
    version: 'v2.7.0',
    fecha: 'Noviembre 2026',
    titulo: '¡Personalización de Tickets, Control de IVA & Cobro Exprés!',
    subtitulo:
      'Control total sobre tus comprobantes de venta: redacta tus políticas de garantía y mensajes de despedida, decide si desglosar IVA o cobrar en neto, y cobra a toda velocidad con la tecla Enter.',
    novedades: [
      {
        categoria: 'Novedad',
        titulo: 'Personalización de Mensajes y Garantías en Tickets',
        descripcion:
          'Ahora puedes redactar libremente en Ajustes tus políticas de garantía o devoluciones (ej. en pinturas preparadas no hay cambios) y tu mensaje de despedida.',
        badge: 'Tickets & Ajustes',
        color: 'emerald',
        iconoTipo: 'layout',
      },
      {
        categoria: 'Mejora',
        titulo: 'Control de Desglose de IVA en Tickets',
        descripcion:
          'Activa o desactiva con un clic si el ticket muestra únicamente el TOTAL neto sin mencionar la palabra IVA, o si prefieres desglosar el 16% para clientes que lo requieran.',
        badge: 'Cuentas Claras',
        color: 'amber',
        iconoTipo: 'sparkles',
      },
      {
        categoria: 'Operación',
        titulo: 'Cobro Exprés con tecla [Enter] & Autoprint',
        descripcion:
          'En la terminal de cobro rápido solo presiona [Enter] y la venta se confirma en 1 segundo. Si tienes activa la impresión automática, el ticket sale de la impresora de inmediato.',
        badge: 'Caja Ultrarrápida',
        color: 'blue',
        iconoTipo: 'layers',
      },
      {
        categoria: 'Novedad',
        titulo: 'Búsqueda Mágica de Tickets con Pistola / QR',
        descripcion:
          'Cuando un cliente traiga su ticket impreso, escanea el código de barras con la pistola o con tu celular para abrir su nota digital en pantalla automáticamente.',
        badge: 'Mostrador Ágil',
        color: 'purple',
        iconoTipo: 'printer',
      },
    ],
  },
  {
    version: 'v2.6.0',
    fecha: 'Noviembre 2026',
    titulo: '¡Soporte Oficial Impresora Térmica 80mm & Modo Alto Contraste!',
    subtitulo:
      'Integración total con impresoras térmicas USB y Bluetooth (Truper PDV-80I), tickets térmicos en negro puro ultra nítido, corte automático a la medida y panel de pruebas en Ajustes.',
    novedades: [
      {
        categoria: 'Novedad',
        titulo: 'Soporte Oficial para Impresoras Térmicas 80mm / 58mm (Truper PDV-80I)',
        descripcion:
          'El sistema ahora formatea automáticamente tus notas de venta para impresoras térmicas de 80mm por cable USB y Bluetooth, con encabezado de tienda, logotipo, tabla de productos, desglose de impuestos y código de barras.',
        badge: 'Impresión & Hardware',
        color: 'emerald',
        iconoTipo: 'printer',
      },
      {
        categoria: 'Mejora',
        titulo: 'Modo Térmico Ultra Alto Contraste (Negro Puro Sólido)',
        descripcion:
          'Se forzaron todos los textos del ticket a negro 100% (#000000) con mayor peso de fuente. La cabeza térmica quema con máxima fuerza eliminando cualquier texto deslavado o borroso.',
        badge: 'Nitidez & Calidad',
        color: 'amber',
        iconoTipo: 'sparkles',
      },
      {
        categoria: 'Operación',
        titulo: 'Corte a la Medida sin Desperdicio de Papel',
        descripcion:
          'El enlace de la tienda y la numeración de hoja ahora están integrados dentro del ticket. Con márgenes cero y la guillotina automática configurada, corta justo donde termina la nota sin desenrollar papel en blanco.',
        badge: 'Ahorro de Papel',
        color: 'blue',
        iconoTipo: 'layers',
      },
      {
        categoria: 'Novedad',
        titulo: 'Panel de Impresora en Ajustes con Ticket de Prueba & Autoprint',
        descripcion:
          'Nueva tarjeta en Ajustes para probar tu impresora con 1 clic sin tocar el inventario real, y opción para activar la impresión automática en cada venta cobrada.',
        badge: 'Ajustes & Flujo Rápido',
        color: 'purple',
        iconoTipo: 'layout',
      },
    ],
  },
  {
    version: 'v2.5.0',
    fecha: 'Noviembre 2026',
    titulo: `¡Novedades de la Versión ${APP_VERSION}!`,
    subtitulo:
      'Nueva experiencia visual adaptada de ConVeMe: pantalla de seguridad Cosmos Glassmorphism, menú lateral plegable, mostrador con KPIs en vivo, steppers táctiles y resurtido avanzado.',
    novedades: [
      {
        categoria: 'Novedad',
        titulo: 'Menú Lateral Plegable con Apertura Suave (Hover Expand)',
        descripcion:
          'El menú lateral ahora se pliega a 72px para dar máxima amplitud a la pantalla del mostrador. Al pasar el cursor, se despliega suavemente a 256px mostrando los nombres y badges completos. Incluye botón para fijarlo si lo deseas.',
        badge: 'Navegación & Ergonomía',
        color: 'emerald',
        iconoTipo: 'layout',
      },
      {
        categoria: 'Operación',
        titulo: 'Hero Mostrador Inteligente con KPIs y Saludo en Vivo',
        descripcion:
          'Encabezado dinámico que saluda según la hora del día (matutino, vespertino o cierre) y calcula en tiempo real las ventas de hoy, el monto facturado, alertas de resurtido y conteo de cubetas 19L.',
        badge: 'Caja & Mostrador',
        color: 'amber',
        iconoTipo: 'sparkles',
      },
      {
        categoria: 'Mejora',
        titulo: 'Stepper Táctil Directo en la Tarjeta de Catálogo',
        descripcion:
          'Ya no necesitas abrir el carrito para ajustar cantidades. Las tarjetas ahora detectan si un producto está en orden y muestran controles directos [-] y [+] con respuesta táctil elástica y tonos sintetizados.',
        badge: 'Catálogo & POS',
        color: 'blue',
        iconoTipo: 'layers',
      },
      {
        categoria: 'Novedad',
        titulo: 'Dashboard y Timeline de 4 Fases en Resurtimiento',
        descripcion:
          'Módulo de resurtido repotenciado con tarjetas de inversión requerida en tiempo real, buscador instantáneo, selector por proveedor, presets rápidos (+Mínimo, +Lote), alerta de aumento de costo y avance visual de pedidos.',
        badge: 'Compras & Logística',
        color: 'purple',
        iconoTipo: 'truck',
      },
      {
        categoria: 'Seguridad',
        titulo: 'Bloqueo Cosmos Glassmorphism con PIN Táctil y Físico',
        descripcion:
          'Pantalla de acceso renovada con atmósfera dual de alta tecnología, orbes luminosos, PIN Pad táctil neo-brutalista, soporte nativo de teclado numérico (0-9) y encriptación SHA-256 local.',
        badge: 'Seguridad & Acceso',
        color: 'rose',
        iconoTipo: 'shield',
      },
    ],
  },
]

export function getUltimaVersion(): ReleaseNotes {
  return HISTORIAL_VERSIONES[0]
}
