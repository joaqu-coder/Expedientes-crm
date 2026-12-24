// Motor 3D de las pantallas de análisis: prismas sobre un canvas 2D, sin
// librerías. Cada pieza es una planta convexa [[x,z],…] levantada de y0 a y0+h.
// Se pinta de atrás hacia adelante; arrastrar gira la escena, tocar una pieza
// llama a onPick. Lo usa Resoluciones (los colores son variables CSS del
// sistema de diseño). Parques conserva su copia interna hasta migrar.
(function(){
  "use strict";

  var sinMovimiento = window.matchMedia("(prefers-reduced-motion: reduce)");

  // Resuelve var(--x) hasta un valor concreto. Acepta arreglos [r,g,b] ya resueltos.
  function colorCss(v){
    if(Array.isArray(v)) return v;
    var s = getComputedStyle(document.documentElement), m, i = 0;
    while((m = /^var\((--[\w-]+)\)$/.exec(v)) && i++ < 6) v = s.getPropertyValue(m[1]).trim();
    return v;
  }
  function rgbDe(v){
    if(Array.isArray(v)) return v;
    var h = colorCss(v).replace("#","");
    if(h.length===3) h = h.replace(/./g,"$&$&");
    var n = parseInt(h,16);
    return [n>>16&255, n>>8&255, n&255];
  }
  // k>1 aclara hacia blanco; k<1 oscurece.
  function sombra(c, k){
    return "rgb("+c.map(function(x){ return Math.round(k>1 ? x+(255-x)*(k-1) : x*k); }).join(",")+")";
  }
  // Mezcla dos colores (t=0 → a, t=1 → b). Devuelve [r,g,b].
  function mezcla(a, b, t){
    var A = rgbDe(a), B = rgbDe(b);
    return A.map(function(x,i){ return Math.round(x + (B[i]-x)*t); });
  }
  function caja(x,z,w,d){ return [[x,z],[x+w,z],[x+w,z+d],[x,z+d]]; }

  // opc: { yaw, pitch, alto, suelo, elevar } — todo opcional.
  function crear(id, opc){
    opc = opc || {};
    var cv = document.getElementById(id);
    if(!cv) return null;
    var ctx = cv.getContext("2d");
    var E = {
      piezas: [], etiquetas: [], suelo: !!opc.suelo,
      yaw: opc.yaw != null ? opc.yaw : -0.55,
      pitch: opc.pitch != null ? opc.pitch : 0.66,
      arriba: false, t: 1, visto: false, caras: [], alto: opc.alto || 300,
      sel: null, alza: 0, elevar: opc.elevar != null ? opc.elevar : 6,
      // Espacio reservado a la izquierda (para nombres largos). Puede ser número o función(ancho).
      margenIzq: opc.margenIzq || 0,
      onPick: null, firma: ""
    };
    var raf = 0, inicio = 0;

    function fuente(tam, peso){ return peso+" "+tam+"px "+getComputedStyle(document.body).fontFamily; }

    E.pintar = function(){
      var W = cv.clientWidth, H = E.alto;
      if(!W) return;
      var dpr = Math.min(2, window.devicePixelRatio || 1);
      if(cv.width !== Math.round(W*dpr) || cv.height !== Math.round(H*dpr)){
        cv.width = Math.round(W*dpr); cv.height = Math.round(H*dpr); cv.style.height = H+"px";
      }
      ctx.setTransform(dpr,0,0,dpr,0,0);
      ctx.clearRect(0,0,W,H);
      E.caras = [];
      if(!E.piezas.length && !E.etiquetas.length) return;

      var R = 1;
      E.piezas.forEach(function(p){ p.pl.forEach(function(q){ R = Math.max(R, Math.hypot(q[0],q[1])); }); });
      E.etiquetas.forEach(function(e){ R = Math.max(R, Math.hypot(e.p[0], e.p[2])); });

      var yaw = E.yaw - (1-E.t)*0.7, pitch = E.arriba ? 1.53 : E.pitch;
      var cy = Math.cos(yaw), sy = Math.sin(yaw), sp = Math.sin(pitch), cp = Math.cos(pitch), f = R*5;
      function proy(x,y,z){
        var X = x*cy - z*sy, Z = x*sy + z*cy;
        var k = f/(f - (Z*cp + y*sp));
        return [X*k, (Z*sp - y*cp)*k];
      }

      // Piso: el rectángulo que cubren las piezas, con un margen.
      var piso = null;
      if(E.suelo && E.piezas.length){
        var a0=1e9, a1=-1e9, b0=1e9, b1=-1e9;
        E.piezas.forEach(function(p){ p.pl.forEach(function(q){
          a0=Math.min(a0,q[0]); a1=Math.max(a1,q[0]); b0=Math.min(b0,q[1]); b1=Math.max(b1,q[1]);
        }); });
        var m = 4;
        piso = { x0:a0-m, x1:a1+m, z0:b0-m, z1:b1+m };
      }

      // Encuadre: caja de todo lo que se dibuja, con las piezas ya completas
      // (así el marco no se mueve mientras crecen).
      var mnX=1e9, mxX=-1e9, mnY=1e9, mxY=-1e9;
      function ver(a){ mnX=Math.min(mnX,a[0]); mxX=Math.max(mxX,a[0]); mnY=Math.min(mnY,a[1]); mxY=Math.max(mxY,a[1]); }
      E.piezas.forEach(function(p){ p.pl.forEach(function(q){
        ver(proy(q[0], p.y0||0, q[1]));
        ver(proy(q[0], (p.y0||0)+p.h, q[1]));
      }); });
      E.etiquetas.forEach(function(e){ ver(proy(e.p[0], e.p[1], e.p[2])); });
      if(piso){ [[piso.x0,piso.z0],[piso.x1,piso.z0],[piso.x1,piso.z1],[piso.x0,piso.z1]].forEach(function(q){ ver(proy(q[0],0,q[1])); }); }
      if(!isFinite(mnX)) return;

      var izq = typeof E.margenIzq === "function" ? E.margenIzq(W) : E.margenIzq;
      var der = 12;
      var anchoUtil = Math.max(40, W - 24 - izq - der);
      var esc3 = Math.min(anchoUtil/Math.max(1e-6, mxX-mnX), (H-52)/Math.max(1e-6, mxY-mnY));
      var ox = 12 + izq + anchoUtil/2 - (mnX+mxX)/2*esc3;
      var oy = (H+22)/2 - (mnY+mxY)/2*esc3;
      function P(x,y,z){ var a = proy(x,y,z); return [ox+a[0]*esc3, oy+a[1]*esc3]; }
      function poli(pts, relleno, trazo){
        ctx.beginPath();
        pts.forEach(function(a,i){ if(i) ctx.lineTo(a[0],a[1]); else ctx.moveTo(a[0],a[1]); });
        ctx.closePath();
        ctx.fillStyle = relleno; ctx.fill();
        ctx.strokeStyle = trazo; ctx.lineWidth = 0.6; ctx.stroke();
      }
      function linea(a, b, color){
        ctx.beginPath(); ctx.moveTo(a[0],a[1]); ctx.lineTo(b[0],b[1]);
        ctx.strokeStyle = color; ctx.lineWidth = 0.5; ctx.stroke();
      }

      // Piso con rejilla de cuartos: ubica el volumen sin ser protagonista.
      if(piso){
        var cuadro = [P(piso.x0,0,piso.z0), P(piso.x1,0,piso.z0), P(piso.x1,0,piso.z1), P(piso.x0,0,piso.z1)];
        poli(cuadro, colorCss("var(--surface-2)"), colorCss("var(--border)"));
        var colRejilla = colorCss("var(--border)");
        for(var g=1; g<4; g++){
          var u = g/4;
          var xg = piso.x0 + (piso.x1-piso.x0)*u, zg = piso.z0 + (piso.z1-piso.z0)*u;
          linea(P(xg,0,piso.z0), P(xg,0,piso.z1), colRejilla);
          linea(P(piso.x0,0,zg), P(piso.x1,0,zg), colRejilla);
        }
      }

      var n = E.piezas.length, rotulos = [];
      E.piezas.map(function(p,i){
        var mx=0, mz=0;
        p.pl.forEach(function(q){ mx+=q[0]; mz+=q[1]; });
        mx/=p.pl.length; mz/=p.pl.length;
        return { p:p, i:i, mx:mx, mz:mz, prof: mx*sy + mz*cy };
      }).sort(function(a,b){ return a.prof-b.prof; }).forEach(function(o){
        var p = o.p;
        // Entrada escalonada: cada pieza crece a su turno.
        var t = Math.max(0, Math.min(1, E.t*1.8 - (o.i/Math.max(1,n))*0.8));
        if(!t) return;
        var e = 1-Math.pow(1-t,3);
        var elegido = E.sel && p.cat===E.sel;
        var base = (p.y0||0) + (1-e)*R*0.35 + (elegido ? E.alza : 0);
        var techo = base + p.h*e;
        var c = rgbDe(p.color);
        ctx.globalAlpha = E.sel && !elegido ? 0.22 : Math.min(1, t*2);
        var L = p.pl.length;
        for(var k=0;k<L;k++){
          var a = p.pl[k], b = p.pl[(k+1)%L];
          var nx = b[1]-a[1], nz = a[0]-b[0];
          var largo = Math.hypot(nx,nz); if(!largo) continue;
          if(nx*(a[0]-o.mx) + nz*(a[1]-o.mz) < 0){ nx=-nx; nz=-nz; }
          var rx = (nx*cy - nz*sy)/largo, rz = (nx*sy + nz*cy)/largo;
          if(rz <= 0.001) continue;
          var lado = [P(a[0],base,a[1]), P(b[0],base,b[1]), P(b[0],techo,b[1]), P(a[0],techo,a[1])];
          var tono = sombra(c, 0.56 + 0.22*rz - 0.1*rx);
          poli(lado, tono, tono);
          E.caras.push({ pts:lado, p:p });
        }
        var top = p.pl.map(function(q){ return P(q[0],techo,q[1]); });
        poli(top, sombra(c,1.04), p.sinBorde ? sombra(c,1.04) : sombra(c,1.35));
        E.caras.push({ pts:top, p:p });
        if(p.rotulo && t===1) rotulos.push({ a:P(o.mx,techo,o.mz), txt:p.rotulo });
        ctx.globalAlpha = 1;
      });

      // Cifras sobre las piezas.
      ctx.font = fuente(11.5, 700);
      ctx.textAlign = "center"; ctx.textBaseline = "bottom";
      ctx.lineJoin = "round"; ctx.lineWidth = 3.5;
      ctx.strokeStyle = colorCss("var(--surface)"); ctx.fillStyle = colorCss("var(--fg)");
      rotulos.forEach(function(r){
        ctx.strokeText(r.txt, r.a[0], r.a[1]-4); ctx.fillText(r.txt, r.a[0], r.a[1]-4);
      });

      // Etiquetas ancladas en el espacio (ejes, nombres, centro de una dona).
      // Aparecen cuando la escena ya creció; su estilo sale de `f`.
      var velo = Math.max(0, Math.min(1, (E.t-0.5)*2));
      E.etiquetas.forEach(function(e){
        if(!velo) return;
        var pos = P(e.p[0], e.p[1], e.p[2]);
        var est = { grande:[22,800,"fg"], normal:[11.5,600,"fg"], suave:[11,500,"muted"] }[e.f || "normal"];
        ctx.globalAlpha = velo;
        ctx.font = fuente(est[0], est[1]);
        ctx.textAlign = e.al || "center"; ctx.textBaseline = e.bl || "middle";
        ctx.strokeStyle = colorCss("var(--surface)");
        ctx.fillStyle = colorCss(est[2]==="muted" ? "var(--muted)" : "var(--fg)");
        ctx.strokeText(e.t, pos[0], pos[1]); ctx.fillText(e.t, pos[0], pos[1]);
        ctx.globalAlpha = 1;
      });
    };

    E.animar = function(){
      cancelAnimationFrame(raf);
      var objetivo = E.sel ? E.elevar : 0;
      if(sinMovimiento.matches){ E.t = 1; E.alza = objetivo; E.pintar(); return; }
      inicio = 0;
      var t0 = E.t, a0 = E.alza;
      raf = requestAnimationFrame(function cuadro(ahora){
        if(!inicio) inicio = ahora;
        var k = (ahora-inicio)/1400;
        E.t = Math.min(1, t0 + k);
        E.alza = a0 + (objetivo - a0) * Math.min(1, k*4);
        E.pintar();
        if(E.t < 1 || k*4 < 1) raf = requestAnimationFrame(cuadro);
      });
    };

    // Recibe piezas nuevas y etiquetas. La entrada se repite solo si cambió el
    // contenido (`firma`); un cambio de filtro que deja lo mismo no vuelve a crecer.
    E.cargar = function(piezas, alto, firma, etiquetas){
      E.piezas = piezas || []; E.alto = alto || E.alto; E.etiquetas = etiquetas || [];
      E.sel = null; E.alza = 0;
      if(firma !== E.firma){
        E.firma = firma; E.t = sinMovimiento.matches ? 1 : 0;
        if(E.visto) E.animar(); else E.pintar();
      } else E.pintar();
    };

    // Resalta una categoría (las demás se atenúan y la elegida se levanta).
    // Tocar la misma de nuevo lo suelta.
    E.resaltar = function(cat){
      E.sel = cat || null;
      E.animar();
    };

    // Dibuja el estado final (para imprimir, o al cambiar de vista sin animar).
    E.pintarFinal = function(){
      E.t = 1; E.alza = E.sel ? E.elevar : 0; E.pintar();
    };

    function dentro(x,y,pts){
      var r = false;
      for(var i=0,j=pts.length-1;i<pts.length;j=i++){
        if((pts[i][1]>y)!==(pts[j][1]>y) && x < (pts[j][0]-pts[i][0])*(y-pts[i][1])/(pts[j][1]-pts[i][1])+pts[i][0]) r = !r;
      }
      return r;
    }

    var toque = null;
    cv.addEventListener("pointerdown", function(ev){ toque = { x:ev.clientX, y:ev.clientY, x0:ev.clientX, y0:ev.clientY, giro:false }; });
    cv.addEventListener("pointermove", function(ev){
      if(!toque) return;
      if(!toque.giro && Math.abs(ev.clientX-toque.x0) > 6){ toque.giro = true; cv.setPointerCapture(ev.pointerId); }
      if(toque.giro){
        E.yaw += (ev.clientX-toque.x)*0.011;
        if(ev.pointerType==="mouse") E.pitch = Math.max(0.3, Math.min(1.3, E.pitch + (ev.clientY-toque.y)*0.006));
        E.t = 1; E.pintar();
      }
      toque.x = ev.clientX; toque.y = ev.clientY;
    });
    cv.addEventListener("pointercancel", function(){ toque = null; });
    cv.addEventListener("pointerup", function(ev){
      var fue = toque; toque = null;
      if(!fue || fue.giro || !E.onPick) return;
      var r = cv.getBoundingClientRect(), x = ev.clientX-r.left, y = ev.clientY-r.top;
      for(var i=E.caras.length-1;i>=0;i--){
        if(dentro(x,y,E.caras[i].pts)){ E.onPick(E.caras[i].p); return; }
      }
    });
    var boton = document.querySelector('[data-vista="'+id+'"]');
    if(boton) boton.addEventListener("click", function(){
      E.arriba = !E.arriba;
      this.textContent = E.arriba ? "En ángulo" : "Desde arriba";
      E.pintar();
    });
    new IntersectionObserver(function(es){
      if(es[0].isIntersecting && !E.visto){ E.visto = true; E.animar(); }
    }, { threshold:0.25 }).observe(cv);
    new ResizeObserver(function(){ E.pintar(); }).observe(cv.parentNode);
    return E;
  }

  window.Escena3D = { crear: crear, colorCss: colorCss, mezcla: mezcla, sombra: sombra, caja: caja };
})();
