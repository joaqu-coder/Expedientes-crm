# Bitácora: ataque hostil a la aplicación (2026-11-28)

Auditoría ofensiva sobre el código y los endpoints de las cuatro apps. Todo corrió
en local (Chromium de Playwright y el Worker con GitHub simulado). **No se atacó
producción.** Cada hallazgo tiene un test que lo reproduce; los tests quedaron en
`npm test`.

## Lo que está bien (y hay que cuidarlo)

| Área | Ataque | Resultado | Test |
|---|---|---|---|
| XSS almacenado | Payloads en **todos** los textos de los datos reales (cierre de atributo, de etiqueta, `onerror`, `onload`, `javascript:`), en las cuatro apps, desktop y 390px, con la ficha abierta | Ningún payload se ejecuta. Control: el payload se ve en pantalla como texto (`esc()` funciona) | `tests/hostil-xss.test.mjs` (48/48) |
| Bypass de la clave | 14 variantes de ruta (mayúsculas, `/` final, `%73ync`, `//`, `..`, `?clave=`), métodos HEAD/OPTIONS/PUT/DELETE/PATCH y 5 valores de cabecera malos | Ninguna llega a GitHub sin clave; todas dan 401 | `tests/hostil-worker.test.mjs` |
| Clave | Comparación de la clave | Tiempo constante (`clavesIguales`) | `tests/hostil-worker.test.mjs` |
| Datos malformados | `null`, números, texto y objetos vacíos mezclados en las listas principales | Las cuatro apps siguen vivas, sin error de JavaScript | `tests/hostil-datos.test.mjs` |
| Prototype pollution | `__proto__` en el cuerpo de un POST | No contamina objetos del Worker | `tests/hostil-worker.test.mjs` |
| Tipos cruzados | `resoluciones` como texto, `_baseSha` como objeto, cuerpo que no es JSON | 422, 409 y 400 respectivamente; nada se escribe | `tests/hostil-worker.test.mjs` |
| UTF-8 y base64 | Tildes, ñ y emoji en los datos | Se preservan (ya documentado en CLAUDE.md, trampa 5) | `tests/worker.test.mjs` |

## Lo que estaba mal y se corrigió

### 1. `/api/health` sin clave revelaba datos de configuración
- **Hallazgo**: devolvía `largo_token` (largo exacto del secreto de GitHub) y
  `claves_env` (nombres de todas las variables de entorno del Worker). Son datos
  que ayudan a un atacante a adivinar o a dirigir un ataque.
- **Gravedad**: media. No es el secreto, pero es información que no hace falta publicar.
- **Corrección**: se quitaron los dos campos. Quedan `tiene_github_token`,
  `auth_activa`, `tiene_binding_assets`, `archivos` y los tamaños (no sensibles).
- **Test**: `tests/hostil-worker.test.mjs` (fallaba antes).

### 2. Sin tope de tamaño en los POST
- **Hallazgo**: un POST de 6 MB llegaba hasta el parseo y fallaba con 500. Sin
  tope, cualquiera con la clave (o cualquiera, en modo transición) podía forzar al
  Worker a leer y parsear cuerpos enormes.
- **Gravedad**: media (denegación de servicio).
- **Corrección**: `leerCuerpoJson()` corta en 5 MB (mira `Content-Length` y el largo
  real; un cliente puede mentir en la cabecera) y responde 413. El dato más grande hoy
  pesa ~320 KB.
- **Test**: `tests/hostil-worker.test.mjs` (fallaba antes).

### 3. Sin protección contra clickjacking
- **Hallazgo**: ninguna respuesta traía `X-Frame-Options` ni `frame-ancestors`. Una
  página ajena podía meter Seguimiento o Proyectos en un iframe invisible y hacer
  clic en Eliminar o Archivar por la víctima.
- **Gravedad**: alta para los botones destructivos.
- **Corrección**: `conCabecerasDeSeguridad()` agrega `X-Frame-Options: DENY` y
  `frame-ancestors 'none'` a todo HTML, y `X-Content-Type-Options: nosniff` y
  `Referrer-Policy` a todas las respuestas.
- **Test**: `tests/hostil-worker.test.mjs` (fallaba antes).

## Lo que queda abierto (con decisión o configuración)

| Punto | Riesgo | Qué hace falta |
|---|---|---|
| **Modo transición de la clave** | **Alto, si `APP_CLAVE` no está cargado.** Sin ella, cualquiera con la URL puede leer los expedientes y reescribir las cuatro bases. | Verificar en producción `GET /api/health` → `auth_activa: true`. **No pude verificarlo desde acá**: el repo no tiene la URL pública. |
| Sin límite de intentos a la clave | Medio: fuerza bruta de la clave | Limitar en el borde (Cloudflare Rate Limiting Rule sobre `/api/*` con 401) o usar una clave larga. Un contador en el Worker no sirve: es stateless. |
| CSP sin `script-src` | Bajo-medio: un XSS futuro podría ejecutar script | Mover los scripts inline a archivos y agregar `script-src 'self'`. Es un cambio aparte, grande. |
| Errores 500 con texto de GitHub | Bajo: el texto es el error de la API, no un secreto | Devolver mensaje genérico y registrar el detalle en el log del Worker. |
| La clave vive en `localStorage` | Bajo mientras no haya XSS (y el test de XSS dice que no hay) | Aceptado: la clave es por dispositivo, a propósito. |
| Un POST válido puede pisar datos de otros dispositivos | Por diseño: el servidor confía en quien tenga la clave | Consecuencia de la clave compartida. Se mitiga con el punto de la clave de arriba. |

## Cómo se reproduce

```bash
node tests/hostil-worker.test.mjs     # Worker: bypass, health, tamaño, JSON, cabeceras
node tests/hostil-datos.test.mjs      # datos basura compartidos, en Chromium
node tests/hostil-xss.test.mjs        # XSS almacenado, en Chromium
```
