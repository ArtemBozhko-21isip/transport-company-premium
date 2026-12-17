/**
 * Интерактивная карта направлений из Белгорода по России (Leaflet).
 *
 * Возможности:
 *  — векторная тёмная подложка Natural Earth с русскими подписями (без внешних тайлов и ключей);
 *  — дуги общего обзора направлений и подписи городов без наложений;
 *  — при выборе города строится реальный автомобильный маршрут через OSRM
 *    (public FOSSGIS instance routing.openstreetmap.de, без API-ключа);
 *  — поиск любого города или населённого пункта России через Nominatim
 *    (nominatim.openstreetmap.org, без API-ключа) с дебаунсом, кэшем и ограничением частоты;
 *  — панель города, «Уточнить поездку», WhatsApp, возврат к обзору.
 *
 * Данные: public/assets/data/routes.json, public/assets/data/basemap.json.
 * Стили: public/assets/css/route-map.css.
 */
(function () {
  'use strict';

  // ?v=2 сбрасывает старые версии данных из кеша браузеров после обновления сайта
  var ROUTES_URL = 'assets/data/routes.json?v=2';
  var BASEMAP_URL = 'assets/data/basemap.json?v=2';

  // Публичный демо-сервер OSRM (FOSSGIS). Для высоконагруженного проекта лучше
  // поднять собственный OSRM/GraphHopper/Valhalla и заменить этот адрес.
  var ROUTING_URL = 'https://routing.openstreetmap.de/routed-car/route/v1/driving/';
  var ROUTING_TIMEOUT_MS = 20000;

  // Граница России (Natural Earth 1:50m, public domain) для проверки геометрии маршрута.
  // Файл загружается один раз при инициализации карты и кэшируется браузером.
  var RUSSIA_BORDER_URL = 'assets/data/russia-border.json?v=1';
  var ROUTE_BORDER_TOLERANCE_KM = 15;

  // Детальная карта OpenStreetMap для приближенных масштабов: тайлы автоматически
  // показывают города, районные центры и другие населённые пункты с подписями.
  // На отдалённом масштабе остаётся векторная подложка Natural Earth.
  var OSM_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  var OSM_TILE_MIN_ZOOM = 5;
  var MAP_MAX_ZOOM = 10;

  // На компактных экранах (смартфоны и планшеты) интерактивные маркеры группируются
  // в кластеры, чтобы точки не перекрывали друг друга; на десктопе композиция прежняя.
  var COMPACT_MAP_MAX_WIDTH = 820;
  var CLUSTER_MAX_ZOOM = 6;
  var PRIMARY_CITY_LIMIT = 26;

  // Порядок значимости городов для подписей и выбора главного города кластера.
  // Используются только названия существующих направлений; координаты не меняются.
  var CITY_SIGNIFICANCE_ORDER = [
    'Москва', 'Санкт-Петербург', 'Новосибирск', 'Екатеринбург', 'Казань',
    'Нижний Новгород', 'Челябинск', 'Самара', 'Омск', 'Ростов-на-Дону',
    'Уфа', 'Красноярск', 'Воронеж', 'Пермь', 'Волгоград', 'Краснодар',
    'Саратов', 'Тюмень', 'Иркутск', 'Хабаровск', 'Владивосток', 'Ярославль',
    'Махачкала', 'Томск', 'Оренбург', 'Кемерово', 'Рязань', 'Астрахань',
    'Пенза', 'Липецк', 'Тула', 'Курск', 'Ставрополь', 'Ульяновск', 'Тверь',
    'Брянск', 'Иваново', 'Симферополь', 'Архангельск', 'Владимир', 'Чита',
    'Калуга', 'Смоленск', 'Вологда', 'Курган', 'Орёл', 'Мурманск', 'Тамбов',
    'Владикавказ', 'Грозный', 'Петрозаводск', 'Кострома', 'Севастополь',
    'Йошкар-Ола', 'Саранск', 'Чебоксары', 'Ижевск', 'Псков', 'Великий Новгород',
    'Киров', 'Магадан', 'Якутск'
  ];
  var CITY_SIGNIFICANCE = {};
  CITY_SIGNIFICANCE_ORDER.forEach(function (name, index) {
    CITY_SIGNIFICANCE[name] = index + 1;
  });

  // Публичный геокодер Nominatim (OpenStreetMap). Бесплатный сервис без SLA:
  // запросы ограничены по частоте, результаты кэшируются. Для замены сервиса
  // достаточно изменить endpoint и функцию normalizeGeocoderResults().
  var GEOCODER = {
    endpoint: 'https://nominatim.openstreetmap.org/search',
    countryCodes: 'ru',
    limit: 8,
    maxResults: 6,
    minQueryLength: 3,
    debounceMs: 700,
    minIntervalMs: 1100,
    timeoutMs: 12000,
    cacheTtlMs: 24 * 60 * 60 * 1000,
    cachePrefix: 'route-map:geocode:v1:',
    maxCacheEntries: 60
  };

  var ALL_LABELS_MIN_ZOOM = 4.0;
  var MAJOR_LABELS_MIN_ZOOM = 2.2;

  var ARC_STYLES = {
    base: { color: '#D4AF37', weight: 0.95, opacity: 0.28 },
    hover: { color: '#E5C158', weight: 1.6, opacity: 0.78 },
    dim: { color: '#B8952C', weight: 0.65, opacity: 0.05 },
    dimHover: { color: '#D4AF37', weight: 1.0, opacity: 0.24 }
  };

  // На детальной карте OSM дуги направлений делаем ненавязчивыми, чтобы не перекрывать
  // названия городов; при наведении на маркер дуга по-прежнему ярко подсвечивается.
  var TILE_ARC_STYLES = {
    base: { color: '#D4AF37', weight: 0.85, opacity: 0.11 },
    hover: { color: '#FFD86B', weight: 2.0, opacity: 0.92 },
    dim: { color: '#B8952C', weight: 0.55, opacity: 0.03 },
    dimHover: { color: '#D4AF37', weight: 1.1, opacity: 0.28 }
  };

  function prefersReducedMotion() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function buildWhatsAppUrl(message) {
    if (window.SITE_APP && typeof window.SITE_APP.buildWhatsAppUrl === 'function') {
      return window.SITE_APP.buildWhatsAppUrl(message);
    }
    var config = window.SITE_CONFIG || {};
    var number = String(config.whatsappNumber || '').replace(/[^\dXx]/g, '');
    return 'https://wa.me/' + number + '?text=' + encodeURIComponent(message || config.whatsappMessage || '');
  }

  function showLoadError(root, loadingEl, message) {
    if (loadingEl) {
      loadingEl.classList.remove('is-hidden');
      loadingEl.classList.add('is-error');
      loadingEl.textContent = message;
    }
    if (root) root.classList.add('route-map--error');
  }

  function fetchJson(url) {
    return fetch(url, { headers: { 'Accept': 'application/json' } }).then(function (response) {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return response.json();
    });
  }

  function markerHtml(city, isOrigin) {
    var name = escapeHtml(city.name);
    if (isOrigin) {
      return '<span class="route-marker route-marker--origin" aria-hidden="true">' +
        '<span class="route-marker__ring"></span>' +
        '<span class="route-marker__ring route-marker__ring--delay"></span>' +
        '<span class="route-marker__dot"></span>' +
        '<span class="route-marker__label route-marker__label--origin">' + name + '</span>' +
        '</span>';
    }
    return '<span class="route-marker" aria-hidden="true">' +
      '<span class="route-marker__dot"></span>' +
      '<span class="route-marker__label">' + name + '</span>' +
      '</span>';
  }

  /**
   * Точки квадратичной дуги Белгород → город (для общего обзора направлений).
   * Дуги — только визуализация географии; реальный автомобильный маршрут строится отдельно через OSRM.
   */
  function buildArcPoints(origin, city) {
    var dLng = city.lng - origin.lng;
    var dLat = city.lat - origin.lat;
    var dist = Math.sqrt(dLng * dLng + dLat * dLat);
    if (dist < 0.001) return [[origin.lat, origin.lng], [city.lat, city.lng]];

    // Единое направление изгиба (влево от направления движения) + ограничение амплитуды
    var nx = -dLat / dist;
    var ny = dLng / dist;
    var bend = Math.min(10, dist * 0.11);
    var ctrlLat = (origin.lat + city.lat) / 2 + ny * bend;
    var ctrlLng = (origin.lng + city.lng) / 2 + nx * bend;

    var steps = dist > 40 ? 28 : (dist > 10 ? 20 : 12);
    var points = [];
    for (var i = 0; i <= steps; i += 1) {
      var t = i / steps;
      var k = 1 - t;
      points.push([
        k * k * origin.lat + 2 * k * t * ctrlLat + t * t * city.lat,
        k * k * origin.lng + 2 * k * t * ctrlLng + t * t * city.lng
      ]);
    }
    return points;
  }

  // ---------- Упрощение геометрии маршрута (Douglas-Peucker) ----------

  function sqSegDist(p, a, b) {
    var x = a[0], y = a[1];
    var dx = b[0] - x, dy = b[1] - y;
    if (dx !== 0 || dy !== 0) {
      var t = ((p[0] - x) * dx + (p[1] - y) * dy) / (dx * dx + dy * dy);
      if (t > 1) { x = b[0]; y = b[1]; } else if (t > 0) { x += dx * t; y += dy * t; }
    }
    dx = p[0] - x; dy = p[1] - y;
    return dx * dx + dy * dy;
  }

  function simplifyLine(points, tolerance) {
    var n = points.length;
    if (n <= 2) return points.slice();
    var sqTol = tolerance * tolerance;
    var keep = new Uint8Array(n);
    keep[0] = 1;
    keep[n - 1] = 1;
    var stack = [[0, n - 1]];

    while (stack.length) {
      var seg = stack.pop();
      var a = seg[0], b = seg[1];
      if (b <= a + 1) continue;
      var maxSq = -1, maxIdx = -1;
      for (var i = a + 1; i < b; i += 1) {
        var d = sqSegDist(points[i], points[a], points[b]);
        if (d > maxSq) { maxSq = d; maxIdx = i; }
      }
      if (maxSq > sqTol) {
        keep[maxIdx] = 1;
        stack.push([a, maxIdx], [maxIdx, b]);
      }
    }

    var out = [];
    for (var j = 0; j < n; j += 1) {
      if (keep[j]) out.push(points[j]);
    }
    return out;
  }

  // Приблизительное расстояние: до 100 км — до целого км, дальше — до десятков км.
  function formatApproxDistance(meters) {
    var km = Number(meters) / 1000;
    if (!isFinite(km) || km <= 0) return '';
    var rounded = km < 100 ? Math.max(1, Math.round(km)) : Math.round(km / 10) * 10;
    return String(rounded).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00A0') + '\u00A0км';
  }

  // Ориентировочное время: от 30 минут округляем до 5 минут, короче — до минуты.
  function approximateDurationMinutes(seconds) {
    var minutes = Number(seconds) / 60;
    if (!isFinite(minutes) || minutes <= 0) return 0;
    if (minutes >= 30) return Math.max(5, Math.round(minutes / 5) * 5);
    return Math.max(1, Math.round(minutes));
  }

  function formatApproxDuration(seconds) {
    var totalMinutes = approximateDurationMinutes(seconds);
    if (!totalMinutes) return '';
    var days = Math.floor(totalMinutes / 1440);
    var hours = Math.floor((totalMinutes % 1440) / 60);
    var minutes = totalMinutes % 60;

    if (days > 0) {
      return days + '\u00A0сут' + (hours > 0 ? '\u00A0' + hours + '\u00A0ч' : '');
    }
    if (hours > 0) {
      return hours + '\u00A0ч' + (minutes > 0 ? '\u00A0' + minutes + '\u00A0мин' : '');
    }
    return minutes + '\u00A0мин';
  }

  // ---------- Поиск населённых пунктов (Nominatim) ----------

  var SETTLEMENT_TYPE_LABELS = {
    city: 'город',
    town: 'город',
    village: 'село',
    hamlet: 'деревня'
  };

  var geocodeMemoryCache = {};

  function normalizeSearchQuery(value) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  }

  function normalizeMatchText(value) {
    return normalizeSearchQuery(value).toLowerCase().replace(/ё/g, 'е');
  }

  function cacheKeyForQuery(query) {
    return normalizeMatchText(query);
  }

  function readGeocodeCache(queryKey) {
    var entry = geocodeMemoryCache[queryKey];
    if (!entry) {
      try {
        var raw = window.localStorage.getItem(GEOCODER.cachePrefix + queryKey);
        if (raw) entry = JSON.parse(raw);
      } catch (error) {
        entry = null;
      }
      if (entry) geocodeMemoryCache[queryKey] = entry;
    }
    if (!entry || !Array.isArray(entry.items) || !isFinite(entry.time)) return null;
    if (Date.now() - entry.time > GEOCODER.cacheTtlMs) return null;
    return entry.items;
  }

  function writeGeocodeCache(queryKey, items) {
    var entry = { time: Date.now(), items: items };
    geocodeMemoryCache[queryKey] = entry;
    try {
      var prefix = GEOCODER.cachePrefix;
      var keys = [];
      for (var i = 0; i < window.localStorage.length; i += 1) {
        var key = window.localStorage.key(i);
        if (key && key.indexOf(prefix) === 0) keys.push(key);
      }
      if (keys.length >= GEOCODER.maxCacheEntries) {
        keys.map(function (cacheKey) {
          var raw = null;
          try { raw = JSON.parse(window.localStorage.getItem(cacheKey) || 'null'); } catch (error) { raw = null; }
          return { key: cacheKey, time: raw && isFinite(raw.time) ? raw.time : 0 };
        }).sort(function (a, b) { return a.time - b.time; })
          .slice(0, keys.length - GEOCODER.maxCacheEntries + 1)
          .forEach(function (record) {
            try { window.localStorage.removeItem(record.key); } catch (error) { /* ignore */ }
          });
      }
      window.localStorage.setItem(prefix + queryKey, JSON.stringify(entry));
    } catch (error) {
      /* localStorage недоступен — остаётся кэш в памяти */
    }
  }

  // Отсекаем нерелевантные подсказки (например, «Королёв» на запрос «Калининград»),
  // но допускаем опечатки в окончании по общему началу слова.
  function matchesSearchName(placeName, query) {
    var normalizedName = normalizeMatchText(placeName);
    var normalizedQuery = normalizeMatchText(query);
    if (!normalizedName || !normalizedQuery) return false;
    if (normalizedName.indexOf(normalizedQuery) !== -1) return true;
    if (normalizedQuery.indexOf(normalizedName) !== -1) return true;
    var prefixLength = Math.min(4, normalizedName.length, normalizedQuery.length);
    return prefixLength >= 3 && normalizedName.slice(0, prefixLength) === normalizedQuery.slice(0, prefixLength);
  }

  // Nominatim возвращает и населённые пункты (place), и границы (boundary).
  // Оставляем только города/сёла/деревни; улицы, магазины, реки и районы отбрасываем.
  function nominatimResultToPlace(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var cls = raw.category || raw.class || '';
    var type = raw.type || '';
    var addressType = raw.addresstype || type;
    var rank = Number(raw.place_rank) || 0;
    var typeLabel = SETTLEMENT_TYPE_LABELS[type] || SETTLEMENT_TYPE_LABELS[addressType] || '';
    var isSettlementPlace = cls === 'place' && Boolean(SETTLEMENT_TYPE_LABELS[type]);
    var isSettlementBoundary = cls === 'boundary' && type === 'administrative' && Boolean(SETTLEMENT_TYPE_LABELS[addressType]) && rank >= 16;
    if (!isSettlementPlace && !isSettlementBoundary) return null;

    var lat = Number(raw.lat);
    var lng = Number(raw.lon);
    if (!isFinite(lat) || !isFinite(lng)) return null;

    var name = raw.name || (raw.namedetails && raw.namedetails['name:ru']) || '';
    if (!name) name = String(raw.display_name || '').split(',')[0].trim();
    if (!name) return null;

    var address = raw.address || {};
    var state = address.state || address.region || '';
    var county = address.county || address.district || '';

    // Калининград и Калининградская область исключены из направлений на карте
    if (normalizeMatchText(name) === 'калининград' || normalizeMatchText(state).indexOf('калининградск') !== -1) return null;

    var regionParts = [];
    if (state) regionParts.push(state);
    var normalizedName = normalizeMatchText(name);
    var normalizedState = normalizeMatchText(state);
    var normalizedCounty = normalizeMatchText(county);
    if (county && normalizedCounty !== normalizedName && normalizedCounty !== normalizedState && normalizedCounty.indexOf(normalizedName) === -1) {
      regionParts.push(county);
    }
    var regionLine = regionParts.join(' · ') || 'Россия';

    var id = raw.osm_type && raw.osm_id
      ? raw.osm_type + ':' + raw.osm_id
      : (raw.place_id ? 'place:' + raw.place_id : lat.toFixed(4) + ',' + lng.toFixed(4));

    return {
      id: String(id),
      name: String(name),
      regionLine: regionLine,
      typeLabel: typeLabel || 'населённый пункт',
      lat: lat,
      lng: lng
    };
  }

  function normalizeGeocoderResults(query, payload) {
    if (!Array.isArray(payload)) return [];
    var seenIds = {};
    var seenGeo = {};
    var places = [];
    for (var i = 0; i < payload.length; i += 1) {
      var place = nominatimResultToPlace(payload[i]);
      if (!place) continue;
      if (!matchesSearchName(place.name, query)) continue;
      var geoKey = normalizeMatchText(place.name) + '|' + normalizeMatchText(place.regionLine) + '|' + place.lat.toFixed(2) + ',' + place.lng.toFixed(2);
      if (seenIds[place.id] || seenGeo[geoKey]) continue;
      seenIds[place.id] = true;
      seenGeo[geoKey] = true;
      places.push(place);
      if (places.length >= GEOCODER.maxResults) break;
    }
    return places;
  }

  function buildGeocoderUrl(query) {
    return GEOCODER.endpoint +
      '?format=jsonv2' +
      '&q=' + encodeURIComponent(query) +
      '&countrycodes=' + encodeURIComponent(GEOCODER.countryCodes) +
      '&accept-language=ru' +
      '&addressdetails=1' +
      '&limit=' + GEOCODER.limit +
      '&featuretype=settlement';
  }

  function fetchGeocode(query, signal) {
    var options = { headers: { 'Accept': 'application/json' } };
    if (signal) options.signal = signal;
    return fetch(buildGeocoderUrl(query), options).then(function (response) {
      if (!response.ok) throw new Error('geocoder_http_' + response.status);
      return response.json();
    }).then(function (payload) {
      return normalizeGeocoderResults(query, payload);
    });
  }

  // ---------- Проверка географии маршрута по границе России ----------

  var BORDER_CELL_DEG = 0.5;
  var BORDER_PAD_LAT_DEG = 0.25;
  var BORDER_PAD_LNG_DEG = 0.6;
  var BORDER_LAT_BAND_DEG = 0.5;

  function ringBBox(ring) {
    var minX = 999;
    var minY = 999;
    var maxX = -999;
    var maxY = -999;
    for (var i = 0; i < ring.length; i += 1) {
      var p = ring[i];
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
    }
    return [minX, minY, maxX, maxY];
  }

  // Индекс рёбер кольца по широтным полосам ускоряет проверку точки внутри полигона.
  function buildRingIndex(ring) {
    var bands = {};
    for (var i = 1; i < ring.length; i += 1) {
      var x1 = ring[i - 1][0], y1 = ring[i - 1][1];
      var x2 = ring[i][0], y2 = ring[i][1];
      if (y1 === y2) continue;
      var startBand = Math.floor(Math.min(y1, y2) / BORDER_LAT_BAND_DEG);
      var endBand = Math.floor(Math.max(y1, y2) / BORDER_LAT_BAND_DEG);
      var edge = [x1, y1, x2, y2];
      for (var b = startBand; b <= endBand; b += 1) {
        (bands[b] || (bands[b] = [])).push(edge);
      }
    }
    return bands;
  }

  function pointInRingXY(x, y, ring, bands) {
    var inside = false;
    if (bands) {
      var edges = bands[Math.floor(y / BORDER_LAT_BAND_DEG)];
      if (!edges) return false;
      for (var e = 0; e < edges.length; e += 1) {
        var ex1 = edges[e][0], ey1 = edges[e][1], ex2 = edges[e][2], ey2 = edges[e][3];
        if (((ey1 > y) !== (ey2 > y)) && (x < (ex2 - ex1) * (y - ey1) / (ey2 - ey1) + ex1)) inside = !inside;
      }
      return inside;
    }
    for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      var xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
      if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }

  // Строит проверялку: точка внутри России + расстояние до границы для допуска
  // у пограничных погрешностей (генерализация Natural Earth 1:50m).
  function buildRussiaBorder(data) {
    if (!data || !Array.isArray(data.polygons) || !data.polygons.length) return null;

    var polygons = [];
    var grid = {};

    function addRingSegments(ring) {
      for (var i = 1; i < ring.length; i += 1) {
        var lng1 = ring[i - 1][0], lat1 = ring[i - 1][1];
        var lng2 = ring[i][0], lat2 = ring[i][1];
        var seg = { x1: lng1, y1: lat1, x2: lng2, y2: lat2 };
        var ix0 = Math.floor((Math.min(lng1, lng2) - BORDER_PAD_LNG_DEG) / BORDER_CELL_DEG);
        var ix1 = Math.floor((Math.max(lng1, lng2) + BORDER_PAD_LNG_DEG) / BORDER_CELL_DEG);
        var iy0 = Math.floor((Math.min(lat1, lat2) - BORDER_PAD_LAT_DEG) / BORDER_CELL_DEG);
        var iy1 = Math.floor((Math.max(lat1, lat2) + BORDER_PAD_LAT_DEG) / BORDER_CELL_DEG);
        for (var ix = ix0; ix <= ix1; ix += 1) {
          for (var iy = iy0; iy <= iy1; iy += 1) {
            var key = ix + ':' + iy;
            (grid[key] || (grid[key] = [])).push(seg);
          }
        }
      }
    }

    for (var p = 0; p < data.polygons.length; p += 1) {
      var poly = data.polygons[p];
      if (!poly || !Array.isArray(poly.outer) || poly.outer.length < 4) continue;
      var outer = poly.outer;
      var holes = [];
      if (Array.isArray(poly.holes)) {
        for (var h = 0; h < poly.holes.length; h += 1) {
          var holeRing = poly.holes[h];
          if (!Array.isArray(holeRing) || holeRing.length < 4) continue;
          holes.push({ ring: holeRing, bbox: ringBBox(holeRing), bands: buildRingIndex(holeRing) });
          addRingSegments(holeRing);
        }
      }
      addRingSegments(outer);
      polygons.push({ outer: outer, bbox: ringBBox(outer), bands: buildRingIndex(outer), holes: holes });
    }
    if (!polygons.length) return null;

    function contains(lng, lat) {
      for (var i = 0; i < polygons.length; i += 1) {
        var poly = polygons[i];
        var bb = poly.bbox;
        if (lng < bb[0] || lng > bb[2] || lat < bb[1] || lat > bb[3]) continue;
        if (!pointInRingXY(lng, lat, poly.outer, poly.bands)) continue;
        var inHole = false;
        for (var k = 0; k < poly.holes.length; k += 1) {
          var hole = poly.holes[k];
          var hb = hole.bbox;
          if (lng < hb[0] || lng > hb[2] || lat < hb[1] || lat > hb[3]) continue;
          if (pointInRingXY(lng, lat, hole.ring, hole.bands)) {
            inHole = true;
            break;
          }
        }
        if (!inHole) return true;
      }
      return false;
    }

    function distanceToBorderKm(lng, lat) {
      var key = Math.floor(lng / BORDER_CELL_DEG) + ':' + Math.floor(lat / BORDER_CELL_DEG);
      var segments = grid[key];
      if (!segments || !segments.length) return Infinity;
      var kx = 111.32 * Math.cos(lat * Math.PI / 180);
      var ky = 110.57;
      var best = Infinity;
      for (var i = 0; i < segments.length; i += 1) {
        var s = segments[i];
        var ax = (s.x1 - lng) * kx, ay = (s.y1 - lat) * ky;
        var bx = (s.x2 - lng) * kx, by = (s.y2 - lat) * ky;
        var dx = bx - ax, dy = by - ay;
        var lenSq = dx * dx + dy * dy;
        var t = 0;
        if (lenSq > 0) {
          t = -(ax * dx + ay * dy) / lenSq;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
        }
        var px = ax + dx * t, py = ay + dy * t;
        var d = px * px + py * py;
        if (d < best) best = d;
      }
      return Math.sqrt(best);
    }

    // Проверяем все точки фактической геометрии маршрута. Небольшие выходы за границу
    // в пределах допуска (погрешность генерализации) считаются допустимыми.
    function isRouteInside(coords, toleranceKm) {
      if (!Array.isArray(coords) || coords.length < 2) return false;
      var tolerance = isFinite(toleranceKm) ? Number(toleranceKm) : ROUTE_BORDER_TOLERANCE_KM;
      var validPoints = 0;
      for (var i = 0; i < coords.length; i += 1) {
        var c = coords[i];
        if (!Array.isArray(c) || c.length < 2) continue;
        var lng = Number(c[0]);
        var lat = Number(c[1]);
        if (!isFinite(lng) || !isFinite(lat)) continue;
        validPoints += 1;
        if (contains(lng, lat)) continue;
        if (distanceToBorderKm(lng, lat) > tolerance) return false;
      }
      return validPoints >= 2;
    }

    return {
      contains: contains,
      isRouteInside: isRouteInside,
      toleranceKm: ROUTE_BORDER_TOLERANCE_KM,
      polygonCount: polygons.length
    };
  }

  // ---------- Инициализация карты ----------

  function initMap(mapEl, root, data, basemap, borderData) {
    var L = window.L;
    var loadingEl = root.querySelector('[data-map-loading]');
    var panel = root.querySelector('[data-route-panel]');
    var panelTitle = root.querySelector('[data-route-title]');
    var panelRegion = root.querySelector('[data-route-region]');
    var panelText = root.querySelector('[data-route-text]');
    var panelClose = root.querySelector('[data-route-close]');
    var formLinks = Array.prototype.slice.call(root.querySelectorAll('[data-route-form]'));
    var waLink = root.querySelector('[data-route-whatsapp]');
    var routeInfo = root.querySelector('[data-route-info]');
    var routeStatus = root.querySelector('[data-route-status]');
    var routeMeta = root.querySelector('[data-route-meta]');
    var routeDistance = root.querySelector('[data-route-distance]');
    var routeTime = root.querySelector('[data-route-time]');
    var routeRetry = root.querySelector('[data-route-retry]');
    var layerNote = root.querySelector('[data-map-layer-note]');
    var overviewBtn = root.querySelector('[data-route-overview]');
    var homeBtn = root.querySelector('[data-map-home]');
    var fitBtn = root.querySelector('[data-map-fit]');
    var searchBox = root.querySelector('[data-map-search]');
    var searchInput = root.querySelector('[data-search-input]');
    var searchClear = root.querySelector('[data-search-clear]');
    var searchSubmit = root.querySelector('[data-search-submit]');
    var searchSpinner = root.querySelector('[data-search-spinner]');
    var searchStatus = root.querySelector('[data-search-status]');
    var searchResults = root.querySelector('[data-search-results]');

    // Проверялка географии маршрута по государственной границе России
    var russiaBorder = buildRussiaBorder(borderData);

    var cities = Array.isArray(data && data.cities) ? data.cities : [];
    var origin = null;
    for (var i = 0; i < cities.length; i += 1) {
      if (cities[i].origin) { origin = cities[i]; break; }
    }
    if (!origin) origin = cities.filter(function (c) { return c.name === 'Белгород'; })[0];
    if (!origin || !cities.length) {
      showLoadError(root, loadingEl, 'Не удалось загрузить данные направлений. Обновите страницу.');
      return;
    }

    // Статистика и пояснение разницы между числом субъектов и направлений
    var totalSubjects = cities.reduce(function (sum, c) { return sum + (Number(c.subjects) || 1); }, 0);
    var destinations = cities.length - 1;
    var subjectsEl = root.querySelector('[data-map-subjects]');
    var destEl = root.querySelector('[data-map-destinations]');
    if (subjectsEl) subjectsEl.textContent = String(totalSubjects);
    if (destEl) destEl.textContent = String(destinations);
    var explainEl = root.querySelector('[data-map-explain] span');
    if (explainEl) {
      explainEl.textContent = totalSubjects + ' субъектов РФ и ' + destinations + ' направлений: Москва и Санкт-Петербург — административные центры двух субъектов каждый, а Белгород — точка отправления. Через поиск можно построить маршрут до любого другого населённого пункта России.';
    }

    // На сенсорных экранах карта не перехватывает свайпы: вертикальный жест прокручивает
    // страницу, а масштаб меняется кнопками +/−, двойным касанием или щипком.
    // На устройствах с мышью перетаскивание карты остаётся доступным.
    var coarsePointer = Boolean(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);

    var map = L.map(mapEl, {
      zoomControl: false,
      attributionControl: false,
      dragging: !coarsePointer,
      minZoom: 1.25,
      maxZoom: MAP_MAX_ZOOM,
      zoomSnap: 0.25,
      zoomDelta: 0.5,
      // Колесо мыши над картой прокручивает страницу, а не приближает карту:
      // масштаб меняется кнопками +/−, двойным щелчком или щипком на сенсорном экране.
      scrollWheelZoom: false,
      wheelPxPerZoomLevel: 90,
      worldCopyJump: false,
      fadeAnimation: !prefersReducedMotion(),
      zoomAnimation: !prefersReducedMotion(),
      markerZoomAnimation: !prefersReducedMotion()
    });

    L.control.zoom({
      position: 'topright',
      zoomInTitle: 'Приблизить',
      zoomOutTitle: 'Отдалить'
    }).addTo(map);

    // Панели слоёв: подложка → реки/озёра → тайлы OSM → дуги → геоподписи → маршрут → маркеры городов
    var paneDefs = { basePane: 210, waterPane: 220, osmPane: 230, arcsPane: 300, labelPane: 430, routePane: 450 };
    Object.keys(paneDefs).forEach(function (name) {
      var pane = map.createPane(name);
      pane.style.zIndex = String(paneDefs[name]);
      pane.style.pointerEvents = 'none';
    });

    // ---------- Детальные тайлы OpenStreetMap при приближении ----------

    var tileLayer = null;
    var tileErrors = 0;
    var tileLayerFailed = false;

    function areTilesActive() {
      return Boolean(tileLayer && !tileLayerFailed && map.getZoom() >= OSM_TILE_MIN_ZOOM);
    }

    function syncTileState() {
      root.classList.toggle('is-tiles-active', areTilesActive());
      root.classList.toggle('is-tiles-unavailable', tileLayerFailed);
      if (layerNote) layerNote.hidden = !tileLayerFailed;
    }

    if (typeof L.tileLayer === 'function') {
      tileLayer = L.tileLayer(OSM_TILE_URL, {
        pane: 'osmPane',
        minZoom: OSM_TILE_MIN_ZOOM,
        maxZoom: MAP_MAX_ZOOM,
        tileSize: 256,
        updateWhenZooming: false,
        keepBuffer: 2,
        className: 'route-osm-tile'
      });
      tileLayer.on('tileload', function () {
        tileErrors = 0;
      });
      tileLayer.on('tileerror', function () {
        if (tileLayerFailed) return;
        tileErrors += 1;
        if (tileErrors >= 4) {
          // Сервис тайлов недоступен: возвращаемся к векторной подложке Natural Earth
          // и сообщаем об этом ненавязчивой строкой под картой.
          tileLayerFailed = true;
          try { map.removeLayer(tileLayer); } catch (error) { /* ignore */ }
          syncTileState();
          refreshArcStyles();
          updateLabels();
        }
      });
      tileLayer.addTo(map);
    }

    // ---------- Векторная подложка Natural Earth (русские названия) ----------

    var geoLabels = [];

    if (basemap) {
      var baseRenderer = L.svg({ pane: 'basePane', padding: 0.7 });
      if (basemap.countries && basemap.countries.features) {
        L.geoJSON(basemap.countries, {
          pane: 'basePane',
          renderer: baseRenderer,
          interactive: false,
          style: function (feature) {
            var isRussia = feature.properties && feature.properties.iso === 'RUS';
            return {
              color: isRussia ? 'rgba(212,175,55,0.56)' : 'rgba(158,178,204,0.32)',
              weight: isRussia ? 1.1 : 0.7,
              opacity: 1,
              fillColor: isRussia ? '#121B25' : '#101720',
              fillOpacity: 1,
              lineJoin: 'round',
              className: 'country-boundary'
            };
          }
        }).addTo(map);
        map.eachLayer(function (layer) {
          if (layer._path && layer.options && layer.options.className === 'country-boundary') {
            L.DomUtil.addClass(layer._path, 'country-boundary');
          }
        });
      }

      // Границы регионов России (Natural Earth admin-1) — чуть заметнее на тёмном фоне
      if (basemap.regions && basemap.regions.features && basemap.regions.features.length) {
        var regionsLayer = L.geoJSON(basemap.regions, {
          pane: 'basePane',
          renderer: baseRenderer,
          interactive: false,
          style: function () {
            return {
              color: 'rgba(150,174,202,0.3)',
              weight: 0.6,
              opacity: 0.85,
              fill: false,
              lineJoin: 'round'
            };
          }
        }).addTo(map);
        regionsLayer.eachLayer(function (layer) {
          if (layer._path) L.DomUtil.addClass(layer._path, 'region-boundary');
          if (layer.eachLayer) {
            layer.eachLayer(function (sub) {
              if (sub._path) L.DomUtil.addClass(sub._path, 'region-boundary');
            });
          }
        });
      }

      var waterRenderer = L.svg({ pane: 'waterPane', padding: 0.7 });
      if (basemap.lakes && basemap.lakes.features && basemap.lakes.features.length) {
        L.geoJSON(basemap.lakes, {
          pane: 'waterPane',
          renderer: waterRenderer,
          interactive: false,
          style: function () {
            return { color: 'rgba(130,163,192,0.38)', weight: 0.7, fillColor: '#070B10', fillOpacity: 1 };
          }
        }).addTo(map);
      }
      if (basemap.rivers && basemap.rivers.features && basemap.rivers.features.length) {
        L.geoJSON(basemap.rivers, {
          pane: 'waterPane',
          renderer: waterRenderer,
          interactive: false,
          style: function () {
            return { color: 'rgba(124,164,194,0.44)', weight: 0.85, opacity: 0.8, fillOpacity: 0 };
          }
        }).addTo(map);
      }

      (basemap.labels || []).forEach(function (label) {
        if (!label || !label.name || !isFinite(label.lat) || !isFinite(label.lng)) return;
        var cls = 'geo-label-wrap geo-label-wrap--' + label.kind + (label.iso === 'RUS' ? ' geo-label-wrap--russia' : '');
        var html = '<span class="geo-label geo-label--' + label.kind + '">' + escapeHtml(label.name) + '</span>';
        var marker = L.marker([label.lat, label.lng], {
          pane: 'labelPane',
          icon: L.divIcon({ className: cls, html: html, iconSize: [0, 0], iconAnchor: [0, 0] }),
          interactive: false,
          keyboard: false
        }).addTo(map);
        geoLabels.push({ label: label, marker: marker });
      });
    }

    // ---------- Маршруты общего обзора (дуги) и маркеры городов ----------

    var arcsRenderer = L.svg({ pane: 'arcsPane', padding: 0.6 });
    var routeRenderer = L.svg({ pane: 'routePane', padding: 0.8 });
    var routeLayer = L.layerGroup().addTo(map);

    var markers = [];
    var routes = [];
    var clusterLayer = L.layerGroup().addTo(map);
    var activeClusters = [];
    var activeCity = null;
    var hoverCity = null;
    var activeTrigger = null;
    var routeRequestId = 0;
    var routeAbort = null;
    var routeState = 'idle';
    var customMarkerEntry = null;

    // Состояние поиска населённых пунктов
    var searchTimer = null;
    var searchAbort = null;
    var searchRequestSeq = 0;
    var lastGeocodeAt = 0;
    var searchPlaces = [];
    var searchActiveIndex = -1;
    var searchComposing = false;

    cities.forEach(function (city) {
      var isOrigin = Boolean(city.origin);
      var line = null;

      if (!isOrigin) {
        line = L.polyline(buildArcPoints(origin, city), {
          pane: 'arcsPane',
          renderer: arcsRenderer,
          color: ARC_STYLES.base.color,
          weight: ARC_STYLES.base.weight,
          opacity: ARC_STYLES.base.opacity,
          lineCap: 'round',
          interactive: false,
          smoothFactor: 0.6,
          className: 'route-line'
        }).addTo(map);
      }

      var icon = L.divIcon({
        className: 'route-marker-wrap' +
          (isOrigin ? ' route-marker-wrap--origin' : '') +
          (!isOrigin && city.major ? ' route-marker-wrap--major' : ''),
        html: markerHtml(city, isOrigin),
        iconSize: isOrigin ? [38, 38] : [28, 28],
        iconAnchor: isOrigin ? [19, 19] : [14, 14]
      });

      var marker = L.marker([city.lat, city.lng], {
        icon: icon,
        keyboard: true,
        title: city.name + ' — ' + city.region,
        alt: city.name + ' — ' + city.region,
        riseOnHover: true,
        zIndexOffset: isOrigin ? 1000 : (city.major ? 200 : 0)
      }).addTo(map);

      var el = marker.getElement();
      if (el) {
        el.setAttribute('role', 'button');
        el.setAttribute('aria-label', city.name + ' — ' + city.region + '. Открыть информацию о направлении');
      }

      marker.on('click', function (event) {
        if (event && event.originalEvent) L.DomEvent.stopPropagation(event.originalEvent);
        selectCity(city);
      });

      marker.on('mouseover', function () {
        if (hoverCity !== city) {
          hoverCity = city;
          refreshArcStyles();
        }
      });

      marker.on('mouseout', function () {
        if (hoverCity === city) {
          hoverCity = null;
          refreshArcStyles();
        }
      });

      city._marker = marker;
      city._line = line;
      markers.push({ city: city, marker: marker, line: line });
      if (line) routes.push({ city: city, line: line });
    });

    // ---------- Кластеризация интерактивных маркеров на компактных экранах ----------

    function isCompactLayout() {
      return mapEl.clientWidth < COMPACT_MAP_MAX_WIDTH;
    }

    function isPrimaryCity(city) {
      var rank = CITY_SIGNIFICANCE[city.name];
      return Boolean(city.origin || city.major || (rank != null && rank <= PRIMARY_CITY_LIMIT));
    }

    function setMarkerClusterHidden(entry, hidden) {
      if (!entry || !entry.city) return;
      if (entry.city.custom || entry.city.origin) return;
      var el = entry.marker.getElement();
      if (!el) return;
      el.classList.toggle('is-cluster-hidden', Boolean(hidden));
      if (hidden) {
        el.classList.remove('is-label-visible', 'is-label-left', 'is-label-right', 'is-label-below');
      }
    }

    function clusterRadiusForZoom(zoom) {
      if (zoom < 2) return 30;
      if (zoom < 3) return 31;
      if (zoom < 4) return 30;
      if (zoom < 5) return 27;
      return 25;
    }

    function clearClusterMarkers() {
      clusterLayer.clearLayers();
      activeClusters = [];
    }

    function clusterBubbleSize(count) {
      if (count >= 20) return 42;
      if (count >= 10) return 38;
      if (count >= 5) return 34;
      return 30;
    }

    function createClusterMarker(group) {
      var members = group.members;
      var count = members.length;
      var dominantEntry = members.slice().sort(function (a, b) {
        return cityPriority(a.entry.city) - cityPriority(b.entry.city);
      })[0].entry;
      var dominantCity = dominantEntry.city;
      var labelText = dominantCity.name;
      var size = clusterBubbleSize(count);
      var centerPoint = L.point(group.sumX / count, group.sumY / count);
      var latlng = map.containerPointToLatLng(centerPoint);
      var html = '<span class="route-cluster" aria-hidden="true">' +
        '<span class="route-cluster__badge" style="width:' + size + 'px;height:' + size + 'px;font-size:' + (size >= 38 ? 13 : 12) + 'px">' + count + '</span>' +
        '<span class="route-cluster__label">' + escapeHtml(labelText) + '</span>' +
        '</span>';
      var icon = L.divIcon({
        className: 'route-cluster-wrap',
        html: html,
        iconSize: [44, 44],
        iconAnchor: [22, 22]
      });
      var names = members.map(function (m) { return m.entry.city.name; });
      var title = 'Группа из ' + count + ' городов, включая ' + dominantCity.name + ' — нажмите, чтобы приблизить';
      var marker = L.marker(latlng, {
        icon: icon,
        keyboard: true,
        title: title,
        alt: title,
        riseOnHover: true,
        zIndexOffset: 500
      }).addTo(clusterLayer);
      var el = marker.getElement();
      if (el) {
        el.setAttribute('role', 'button');
        el.setAttribute('aria-label', title);
      }
      marker.on('click', function (event) {
        if (event && event.originalEvent) L.DomEvent.stopPropagation(event.originalEvent);
        var bounds = L.latLngBounds(members.map(function (m) { return [m.entry.city.lat, m.entry.city.lng]; }));
        if (!bounds.isValid()) return;
        var currentZoom = map.getZoom();
        var fitZoom = map.getBoundsZoom(bounds, false, L.point(64, 64));
        var targetMax = Math.max(currentZoom + 1, Math.min(8, fitZoom));
        map.fitBounds(bounds, {
          paddingTopLeft: [30, 30],
          paddingBottomRight: [30, 30],
          maxZoom: targetMax,
          animate: !prefersReducedMotion(),
          duration: 0.65
        });
      });
      activeClusters.push({
        marker: marker,
        element: el,
        members: members,
        dominant: dominantCity,
        labelText: labelText,
        latlng: latlng,
        priority: cityPriority(dominantCity) - 0.5
      });
      // Для отладки/тестов: состав кластера без раскрытия внутренних ссылок наружу
      if (el) {
        el.setAttribute('data-cluster-count', String(count));
        el.setAttribute('data-cluster-cities', names.slice(0, 12).join(', '));
      }
    }

    function updateMarkerClusters() {
      clearClusterMarkers();
      var compact = isCompactLayout();
      root.classList.toggle('is-compact-map', compact);

      if (!compact) {
        markers.forEach(function (item) { setMarkerClusterHidden(item, false); });
        return;
      }

      var zoom = map.getZoom();
      if (zoom >= CLUSTER_MAX_ZOOM) {
        markers.forEach(function (item) { setMarkerClusterHidden(item, false); });
        return;
      }

      var width = mapEl.clientWidth;
      var height = mapEl.clientHeight;
      var candidates = [];
      markers.forEach(function (item) {
        var city = item.city;
        if (!city || city.custom) {
          setMarkerClusterHidden(item, false);
          return;
        }
        if (city.origin || city === activeCity) {
          setMarkerClusterHidden(item, false);
          return;
        }
        var pt = map.latLngToContainerPoint([city.lat, city.lng]);
        if (pt.x < -90 || pt.y < -90 || pt.x > width + 90 || pt.y > height + 90) {
          setMarkerClusterHidden(item, true);
          return;
        }
        candidates.push({ entry: item, x: pt.x, y: pt.y });
      });

      candidates.sort(function (a, b) {
        return cityPriority(a.entry.city) - cityPriority(b.entry.city);
      });

      var radius = clusterRadiusForZoom(zoom);
      var groups = [];
      candidates.forEach(function (point) {
        var bestGroup = null;
        var bestDistance = radius;
        for (var g = 0; g < groups.length; g += 1) {
          var group = groups[g];
          var gx = group.sumX / group.count;
          var gy = group.sumY / group.count;
          var distance = Math.hypot(point.x - gx, point.y - gy);
          if (distance < bestDistance) {
            bestDistance = distance;
            bestGroup = group;
          }
        }
        if (!bestGroup) {
          bestGroup = { members: [], sumX: 0, sumY: 0, count: 0 };
          groups.push(bestGroup);
        }
        bestGroup.members.push(point);
        bestGroup.sumX += point.x;
        bestGroup.sumY += point.y;
        bestGroup.count += 1;
      });

      var originPoint = map.latLngToContainerPoint([origin.lat, origin.lng]);
      var originLabelW = labelWidthFor(origin.name) + 30;
      var forbiddenRects = [
        { left: originPoint.x - 21, right: originPoint.x + 21, top: originPoint.y - 21, bottom: originPoint.y + 21 },
        // На компактных экранах подпись Белгорода размещается под маркером
        { left: originPoint.x - originLabelW / 2, right: originPoint.x + originLabelW / 2, top: originPoint.y + 17, bottom: originPoint.y + 54 }
      ];
      // Кластеры не должны прятаться под кнопками масштаба
      var zoomControlEl = root.querySelector('.leaflet-control-zoom');
      if (zoomControlEl) {
        var zoomControlRect = zoomControlEl.getBoundingClientRect();
        var mapBox = mapEl.getBoundingClientRect();
        if (zoomControlRect.width && zoomControlRect.height) {
          forbiddenRects.push({
            left: zoomControlRect.left - mapBox.left - 4,
            right: zoomControlRect.right - mapBox.left + 4,
            top: zoomControlRect.top - mapBox.top - 4,
            bottom: zoomControlRect.bottom - mapBox.top + 4
          });
        }
      }
      if (activeCity && !activeCity.origin) {
        var activePoint = map.latLngToContainerPoint([activeCity.lat, activeCity.lng]);
        forbiddenRects.push({
          left: activePoint.x - 17,
          right: activePoint.x + 17,
          top: activePoint.y - 17,
          bottom: activePoint.y + 17
        });
        // Соседние одиночные маркеры рядом с выбранным пунктом тоже убираем под кластер,
        // чтобы они не перекрывали его маркер
        groups.forEach(function (group) {
          if (group.count !== 1) return;
          var p = group.members[0];
          if (Math.hypot(p.x - activePoint.x, p.y - activePoint.y) < 34) {
            setMarkerClusterHidden(p.entry, true);
            group.hiddenNearActive = true;
          }
        });
        groups = groups.filter(function (group) { return !group.hiddenNearActive; });
      }

      function groupBubbleRect(group) {
        var r = clusterBubbleSize(group.count) / 2;
        var cx = group.sumX / group.count;
        var cy = group.sumY / group.count;
        return { left: cx - r, right: cx + r, top: cy - r, bottom: cy + r };
      }

      function rectsIntersect(a, b, pad) {
        return a.left < b.right + pad && a.right > b.left - pad && a.top < b.bottom + pad && a.bottom > b.top - pad;
      }

      function isVisibleSingle(group) {
        return group.count === 1 && (zoom >= 3 || isPrimaryCity(group.members[0].entry.city));
      }

      function mergePair(target, source, index) {
        target.members = target.members.concat(source.members);
        target.sumX += source.sumX;
        target.sumY += source.sumY;
        target.count += source.count;
        if (index != null) groups.splice(index, 1);
      }

      function mergeRadius(group) {
        return group.count > 1 ? clusterBubbleSize(group.count) / 2 + 3 : 10;
      }

      function mergeOverlappingGroups() {
        var changed = true;
        while (changed) {
          changed = false;
          for (var i = 0; i < groups.length && !changed; i += 1) {
            var a = groups[i];
            if (!(a.count > 1 || isVisibleSingle(a))) continue;
            var ax = a.sumX / a.count;
            var ay = a.sumY / a.count;
            for (var j = i + 1; j < groups.length; j += 1) {
              var b = groups[j];
              if (!(b.count > 1 || isVisibleSingle(b))) continue;
              var bx = b.sumX / b.count;
              var by = b.sumY / b.count;
              var dist = Math.hypot(ax - bx, ay - by);
              if (dist < mergeRadius(a) + mergeRadius(b) + 2) {
                mergePair(a, b, j);
                changed = true;
                break;
              }
            }
          }
        }
      }

      function keepClustersAwayFromOrigin() {
        groups.forEach(function (group) {
          if (group.count < 2) return;
          var r = clusterBubbleSize(group.count) / 2;
          var cx = group.sumX / group.count;
          var cy = group.sumY / group.count;
          var steps = 0;
          while (steps < 160) {
            var rect = { left: cx - r, right: cx + r, top: cy - r, bottom: cy + r };
            var hit = null;
            for (var f = 0; f < forbiddenRects.length; f += 1) {
              if (rectsIntersect(rect, forbiddenRects[f], 3)) { hit = forbiddenRects[f]; break; }
            }
            if (!hit) break;
            var fx = (hit.left + hit.right) / 2;
            var fy = (hit.top + hit.bottom) / 2;
            var dx = cx - fx;
            var dy = cy - fy;
            var dist = Math.hypot(dx, dy);
            if (dist < 0.5) {
              var dominant = group.members.slice().sort(function (a, b) {
                return cityPriority(a.entry.city) - cityPriority(b.entry.city);
              })[0].entry.city;
              var dp = map.latLngToContainerPoint([dominant.lat, dominant.lng]);
              dx = dp.x - fx;
              dy = dp.y - fy;
              dist = Math.hypot(dx, dy);
              if (dist < 0.5) { dx = 0; dy = -1; dist = 1; }
            }
            cx += (dx / dist) * 1.5;
            cy += (dy / dist) * 1.5;
            steps += 1;
          }
          // Не даём кластеру выйти за пределы карты
          cx = Math.max(r + 4, Math.min(width - r - 4, cx));
          cy = Math.max(r + 4, Math.min(height - r - 4, cy));
          group.sumX = cx * group.count;
          group.sumY = cy * group.count;
        });
      }

      function hasAnyOverlap() {
        var clusterRects = groups.filter(function (g) { return g.count > 1; }).map(groupBubbleRect);
        var singles = groups.filter(isVisibleSingle).map(function (g) {
          var p = g.members[0];
          return { left: p.x - 9, right: p.x + 9, top: p.y - 9, bottom: p.y + 9 };
        });
        for (var i = 0; i < clusterRects.length; i += 1) {
          for (var j = i + 1; j < clusterRects.length; j += 1) {
            if (rectsIntersect(clusterRects[i], clusterRects[j], 2)) return true;
          }
          for (var k = 0; k < singles.length; k += 1) {
            if (rectsIntersect(clusterRects[i], singles[k], 2)) return true;
          }
          if (forbiddenRects.some(function (fr) { return rectsIntersect(clusterRects[i], fr, 1); })) return true;
        }
        return false;
      }

      for (var pass = 0; pass < 10; pass += 1) {
        mergeOverlappingGroups();
        keepClustersAwayFromOrigin();
        mergeOverlappingGroups();
        if (!hasAnyOverlap()) break;
      }
      mergeOverlappingGroups();

      groups.forEach(function (group) {
        if (group.members.length === 1) {
          var entry = group.members[0].entry;
          var pt = group.members[0];
          var nearOrigin = Math.hypot(pt.x - originPoint.x, pt.y - originPoint.y) < 34;
          var visible = !nearOrigin && isVisibleSingle(group);
          setMarkerClusterHidden(entry, !visible);
        } else {
          group.members.forEach(function (member) {
            setMarkerClusterHidden(member.entry, true);
          });
          createClusterMarker(group);
        }
      });
    }

    // ---------- Состояния дуг ----------

    function applyArcState(line, state, styles) {
      if (!line) return;
      var palette = styles || ARC_STYLES;
      line.setStyle(palette[state] || palette.base);
    }

    function refreshArcStyles() {
      var styles = areTilesActive() ? TILE_ARC_STYLES : ARC_STYLES;
      var routeMode = activeCity && !activeCity.origin;
      routes.forEach(function (item) {
        var state = 'base';
        if (routeMode) {
          state = (item.city === hoverCity && item.city !== activeCity) ? 'dimHover' : 'dim';
        } else if (!activeCity || activeCity.origin) {
          state = item.city === hoverCity ? 'hover' : 'base';
        }
        applyArcState(item.line, state, styles);
      });
    }

    // ---------- Маркер населённого пункта, выбранного через поиск ----------

    function removeCustomMarker() {
      if (!customMarkerEntry) return;
      var entry = customMarkerEntry;
      customMarkerEntry = null;
      map.removeLayer(entry.marker);
      markers = markers.filter(function (item) { return item !== entry; });
    }

    function addCustomMarker(city) {
      removeCustomMarker();
      var icon = L.divIcon({
        className: 'route-marker-wrap route-marker-wrap--custom',
        html: markerHtml(city, false),
        iconSize: [28, 28],
        iconAnchor: [14, 14]
      });
      var marker = L.marker([city.lat, city.lng], {
        icon: icon,
        keyboard: true,
        title: city.name + ' — ' + city.region,
        alt: city.name + ' — ' + city.region,
        riseOnHover: true,
        zIndexOffset: 3000
      }).addTo(map);
      var el = marker.getElement();
      if (el) {
        el.setAttribute('role', 'button');
        el.setAttribute('aria-label', city.name + ' — ' + city.region + '. Выбранный населённый пункт');
      }
      marker.on('click', function (event) {
        if (event && event.originalEvent) L.DomEvent.stopPropagation(event.originalEvent);
        selectCity(city);
      });
      city._marker = marker;
      city._line = null;
      customMarkerEntry = { city: city, marker: marker, line: null };
      markers.push(customMarkerEntry);
    }

    // ---------- Подписи: города + русские географические названия ----------

    function labelWidthFor(name) {
      return Math.min(180, Math.max(40, name.length * 7.4 + 20));
    }

    function rectsOverlap(a, b, pad) {
      return !(a.right + pad < b.left || a.left - pad > b.right || a.bottom + pad < b.top || a.top - pad > b.bottom);
    }

    function geoMinZoom(label) {
      if (label.kind === 'country') {
        if (label.iso === 'RUS') return 1.2;
        return Math.max(2, Math.min(5, Number(label.minZoom) || 2));
      }
      if (label.kind === 'ocean') return 1.5;
      return Number(label.minZoom) || 3;
    }

    function geoPriority(label) {
      if (label.iso === 'RUS') return 0;
      if (label.kind === 'region') return 1;
      if (label.kind === 'ocean') return 2;
      if (label.kind === 'sea') return 3;
      if (label.kind === 'lake') return 4;
      return 10 + (Number(label.rank) || 5);
    }

    function cityPriority(city) {
      if (city === activeCity) return -100;
      if (city.origin) return -90;
      if (city.custom) return -80;
      var rank = CITY_SIGNIFICANCE[city.name];
      if (rank != null) return -70 + rank / 1000;
      if (city.major) return -40 + cities.indexOf(city) / 1000;
      return 100 + cities.indexOf(city);
    }

    function updateLabels() {
      var zoom = map.getZoom();
      var size = map.getSize();
      var bounds = map.getBounds();
      var compact = isCompactLayout();
      var tilesActive = areTilesActive();
      var placedLabels = [];
      var markerDots = [];
      var visibleMarkerBlocks = [];

      // Кнопки масштаба не должны перекрывать подписи
      var controlBlock = null;
      var zoomControl = root.querySelector('.leaflet-control-zoom');
      if (zoomControl) {
        var controlRect = zoomControl.getBoundingClientRect();
        var mapRect = mapEl.getBoundingClientRect();
        if (controlRect.width && controlRect.height) {
          controlBlock = {
            left: controlRect.left - mapRect.left - 4,
            right: controlRect.right - mapRect.left + 4,
            top: controlRect.top - mapRect.top - 4,
            bottom: controlRect.bottom - mapRect.top + 4
          };
        }
      }

      activeClusters.forEach(function (cluster) {
        if (cluster.element) cluster.element.classList.remove('is-label-visible', 'is-label-left', 'is-label-right', 'is-label-below', 'is-label-side-right', 'is-label-side-left');
      });

      var visibleCityCandidates = markers.filter(function (item) {
        var city = item.city;
        if (!city) return false;
        var el = city._marker && city._marker.getElement();
        if (!el) return false;
        if (el.classList.contains('is-cluster-hidden')) return false;
        return true;
      }).map(function (item) { return item.city; });

      // Габариты видимых маркеров и кластеров — для коллизий подписей и геоподписей
      visibleCityCandidates.forEach(function (city) {
        var latlng = city._marker.getLatLng();
        if (!bounds.contains(latlng)) return;
        var pt = map.latLngToContainerPoint(latlng);
        var half = city.origin ? 17 : 9;
        markerDots.push({ left: pt.x - 8, right: pt.x + 8, top: pt.y - 8, bottom: pt.y + 8 });
        if (compact) visibleMarkerBlocks.push({ left: pt.x - half, right: pt.x + half, top: pt.y - half, bottom: pt.y + half, owner: city });
      });
      activeClusters.forEach(function (cluster) {
        var pt = map.latLngToContainerPoint(cluster.latlng);
        var bubbleHalf = clusterBubbleSize(cluster.members.length) / 2;
        markerDots.push({ left: pt.x - bubbleHalf - 1, right: pt.x + bubbleHalf + 1, top: pt.y - bubbleHalf - 1, bottom: pt.y + bubbleHalf + 1 });
        if (compact) visibleMarkerBlocks.push({ left: pt.x - bubbleHalf - 3, right: pt.x + bubbleHalf + 3, top: pt.y - bubbleHalf - 3, bottom: pt.y + bubbleHalf + 3, owner: cluster });
      });

      function collidesWithVisibleMarker(rect, owner, pad) {
        if (!compact) return false;
        for (var i = 0; i < visibleMarkerBlocks.length; i += 1) {
          var block = visibleMarkerBlocks[i];
          if (block.owner === owner) continue;
          if (rectsOverlap(rect, block, pad)) return true;
        }
        return false;
      }

      // Кандидаты на подпись: видимые города и кластеры (у кластера — главный город + количество)
      var labelCandidates = visibleCityCandidates.map(function (city) {
        return { kind: 'city', city: city, priority: cityPriority(city) };
      });
      if (compact && !tilesActive) {
        activeClusters.forEach(function (cluster) {
          if (!cluster.labelText || !cluster.element) return;
          labelCandidates.push({ kind: 'cluster', cluster: cluster, priority: cluster.priority });
        });
      }
      labelCandidates.sort(function (a, b) { return a.priority - b.priority; });

      labelCandidates.forEach(function (candidate) {
        if (candidate.kind === 'cluster') {
          var cluster = candidate.cluster;
          var clusterEl = cluster.element;
          if (!clusterEl) return;
          var clusterLabel = clusterEl.querySelector('.route-cluster__label');
          if (!clusterLabel) return;
          var clusterLatLng = cluster.latlng;
          var clusterInBounds = bounds.contains(clusterLatLng);
          var clusterPt = map.latLngToContainerPoint(clusterLatLng);
          var clusterWidth = clusterLabel.offsetWidth || labelWidthFor(cluster.labelText);
          var clusterHeight = clusterLabel.offsetHeight || 25;
          var clusterHalf = 22;

          function buildClusterRect(below, extra, forceAlign) {
            var gap = 4 + extra;
            var top = below ? clusterPt.y + clusterHalf + gap : clusterPt.y - clusterHalf - gap - clusterHeight;
            var rect = { left: clusterPt.x - clusterWidth / 2, right: clusterPt.x + clusterWidth / 2, top: top, bottom: top + clusterHeight };
            var align = forceAlign || '';
            if (align === 'left') {
              rect.left = clusterPt.x - clusterHalf;
              rect.right = rect.left + clusterWidth;
            } else if (align === 'right') {
              rect.right = clusterPt.x + clusterHalf;
              rect.left = rect.right - clusterWidth;
            } else if (clusterInBounds && rect.left < 4) {
              rect.left = clusterPt.x - clusterHalf;
              rect.right = rect.left + clusterWidth;
              align = 'left';
            } else if (clusterInBounds && rect.right > size.x - 4) {
              rect.right = clusterPt.x + clusterHalf;
              rect.left = rect.right - clusterWidth;
              align = 'right';
            }
            return { rect: rect, align: align };
          }

          function clusterRectFits(rect, markerPad) {
            var fits = clusterInBounds && rect.left >= -2 && rect.right <= size.x + 2 && rect.top >= -4 && rect.bottom <= size.y + 4;
            if (!fits) return false;
            if (controlBlock && rectsOverlap(rect, controlBlock, 0)) return false;
            if (placedLabels.some(function (r) { return rectsOverlap(rect, r, 4); })) return false;
            if (collidesWithVisibleMarker(rect, cluster, markerPad)) return false;
            return true;
          }

          function buildClusterSideRect(side) {
            var rect;
            // Геометрия совпадает с CSS: подпись стоит сбоку от бейджа кластера с зазором 3 px
            if (side === 'right') {
              rect = { left: clusterPt.x + clusterHalf + 2, right: clusterPt.x + clusterHalf + 2 + clusterWidth, top: clusterPt.y - clusterHeight / 2, bottom: clusterPt.y + clusterHeight / 2 };
            } else {
              rect = { right: clusterPt.x - clusterHalf - 2, left: clusterPt.x - clusterHalf - 2 - clusterWidth, top: clusterPt.y - clusterHeight / 2, bottom: clusterPt.y + clusterHeight / 2 };
            }
            return rect;
          }

          var showClusterLabel = false;
          var clusterBelow = false;
          var clusterAlign = '';
          var clusterSide = '';
          var clusterRect = null;
          if (!tilesActive && clusterInBounds) {
            var placements = [
              { below: false, align: '' },
              { below: true, align: '' },
              { below: false, align: 'left' },
              { below: false, align: 'right' },
              { below: true, align: 'left' },
              { below: true, align: 'right' }
            ];
            for (var pl = 0; pl < placements.length; pl += 1) {
              var option = placements[pl];
              var candidate = buildClusterRect(option.below, 0, option.align);
              if (clusterRectFits(candidate.rect, 3)) {
                showClusterLabel = true;
                clusterBelow = option.below;
                clusterRect = candidate.rect;
                clusterAlign = candidate.align;
                break;
              }
            }
            if (!showClusterLabel) {
              var sides = ['right', 'left'];
              for (var s = 0; s < sides.length; s += 1) {
                var sideRect = buildClusterSideRect(sides[s]);
                if (clusterRectFits(sideRect, 1)) {
                  showClusterLabel = true;
                  clusterSide = sides[s];
                  clusterRect = sideRect;
                  break;
                }
              }
            }
          }
          if (showClusterLabel) placedLabels.push(clusterRect);
          clusterEl.classList.toggle('is-label-visible', showClusterLabel);
          clusterEl.classList.toggle('is-label-left', showClusterLabel && clusterAlign === 'left');
          clusterEl.classList.toggle('is-label-right', showClusterLabel && clusterAlign === 'right');
          clusterEl.classList.toggle('is-label-below', showClusterLabel && clusterBelow);
          clusterEl.classList.toggle('is-label-side-right', showClusterLabel && clusterSide === 'right');
          clusterEl.classList.toggle('is-label-side-left', showClusterLabel && clusterSide === 'left');
          return;
        }

        var city = candidate.city;
        var el = city._marker.getElement();
        if (!el) return;
        var label = el.querySelector('.route-marker__label');
        if (!label) return;

        var latlng = city._marker.getLatLng();
        var inBounds = bounds.contains(latlng);
        var pt = map.latLngToContainerPoint(latlng);
        var width = label.offsetWidth || labelWidthFor(city.name);
        var iconHalf = city.origin ? 19 : 14;
        var isActive = city === activeCity;
        var labelBelow = compact && Boolean(city.origin) && !isActive;
        var labelHeight = label.offsetHeight || 23;
        var rect;
        if (labelBelow) {
          rect = {
            left: pt.x - width / 2,
            right: pt.x + width / 2,
            top: pt.y + iconHalf + 2,
            bottom: pt.y + iconHalf + 2 + labelHeight
          };
          if (inBounds && rect.bottom > size.y - 2) {
            labelBelow = false;
            rect = { left: pt.x - width / 2, right: pt.x + width / 2, top: pt.y - 36, bottom: pt.y - 12 };
          }
        } else {
          rect = { left: pt.x - width / 2, right: pt.x + width / 2, top: pt.y - 36, bottom: pt.y - 12 };
        }
        var align = '';
        if (inBounds && rect.left < 4) {
          rect.left = pt.x - iconHalf;
          rect.right = rect.left + width;
          align = 'left';
        } else if (inBounds && rect.right > size.x - 4) {
          rect.right = pt.x + iconHalf;
          rect.left = rect.right - width;
          align = 'right';
        }

        var fits = inBounds && rect.left >= -2 && rect.right <= size.x + 2 && rect.top >= -4 && rect.bottom <= size.y + 4;
        var underControl = Boolean(controlBlock && rectsOverlap(rect, controlBlock, 0));
        var collides = placedLabels.some(function (r) { return rectsOverlap(rect, r, compact ? 5 : 6); });
        var overlapsMarker = collidesWithVisibleMarker(rect, city, 3);
        var show = false;

        if (isActive) {
          show = inBounds;
        } else if (!fits || underControl) {
          show = false;
        } else if (tilesActive) {
          // На детальной карте OSM названия уже есть на тайлах; оставляем только Белгород
          show = Boolean(city.origin);
        } else if (compact) {
          if (city.origin) {
            // Белгород — главная точка отправления: подпись показываем всегда
            show = true;
          } else if (isPrimaryCity(city)) {
            show = zoom >= 1.25 && !collides && !overlapsMarker;
          } else if (zoom >= 3) {
            show = !collides && !overlapsMarker;
          }
        } else if (city.origin) {
          show = !placedLabels.some(function (r) { return rectsOverlap(rect, r, 5); });
        } else if (city.major) {
          show = zoom >= MAJOR_LABELS_MIN_ZOOM && !placedLabels.some(function (r) { return rectsOverlap(rect, r, 6); });
        } else if (zoom >= ALL_LABELS_MIN_ZOOM) {
          show = !placedLabels.some(function (r) { return rectsOverlap(rect, r, 6); });
        }

        if (show && !isActive) placedLabels.push(rect);
        el.classList.toggle('is-label-visible', show);
        el.classList.toggle('is-label-left', show && align === 'left');
        el.classList.toggle('is-label-right', show && align === 'right');
        el.classList.toggle('is-label-below', show && labelBelow);
      });

      // 2. Русские географические подписи (страны, моря, регионы, озёра)
      if (tilesActive) {
        geoLabels.forEach(function (item) {
          var geoEl = item.marker.getElement();
          if (geoEl) geoEl.classList.remove('is-visible');
        });
        return;
      }
      var blocked = placedLabels.concat(markerDots);
      if (controlBlock) blocked.push(controlBlock);
      geoLabels.slice().sort(function (a, b) {
        return geoPriority(a.label) - geoPriority(b.label);
      }).forEach(function (item) {
        var el = item.marker.getElement();
        if (!el) return;
        var labelEl = el.querySelector('.geo-label');
        var show = false;

        if (labelEl && zoom >= geoMinZoom(item.label)) {
          var latlng = item.marker.getLatLng();
          if (bounds.contains(latlng)) {
            var pt = map.latLngToContainerPoint(latlng);
            var w = labelEl.offsetWidth || (item.label.name.length * 7.2 + 10);
            var h = labelEl.offsetHeight || 16;
            var rect = { left: pt.x - w / 2, right: pt.x + w / 2, top: pt.y - h / 2, bottom: pt.y + h / 2 };
            var fits = rect.left >= 2 && rect.right <= size.x - 2 && rect.top >= 2 && rect.bottom <= size.y - 2;
            if (fits && !blocked.some(function (r) { return rectsOverlap(rect, r, 5); })) {
              show = true;
              blocked.push(rect);
            }
          }
        }
        el.classList.toggle('is-visible', show);
      });
    }

    // ---------- Панель города и маршрут ----------

    function setRouteInfo(state, statusText, metrics, showRetry) {
      if (!routeInfo) return;
      routeInfo.hidden = state === 'hidden';
      routeInfo.classList.toggle('is-loading', state === 'loading');
      routeInfo.classList.toggle('is-success', state === 'success');
      routeInfo.classList.toggle('is-error', state === 'error');
      if (routeStatus) routeStatus.textContent = statusText || '';

      var distanceText = metrics && metrics.distanceText ? metrics.distanceText : '';
      var timeText = metrics && metrics.timeText ? metrics.timeText : '';
      if (routeMeta) routeMeta.hidden = !distanceText && !timeText;
      if (routeDistance) {
        routeDistance.hidden = !distanceText;
        if (distanceText) {
          routeDistance.innerHTML = 'Примерное расстояние: <strong>' + escapeHtml(distanceText) + '</strong>';
        } else {
          routeDistance.textContent = '';
        }
      }
      if (routeTime) {
        routeTime.hidden = !timeText;
        if (timeText) {
          routeTime.innerHTML = 'Ориентировочное время в пути: <strong>' + escapeHtml(timeText) + '</strong>';
        } else {
          routeTime.textContent = '';
        }
      }
      if (routeRetry) routeRetry.hidden = !showRetry;
    }

    function hidePanel() {
      if (panel) panel.hidden = true;
    }

    function setEndpointClasses(city, enabled) {
      if (!city || !city._marker) return;
      var el = city._marker.getElement();
      if (!el) return;
      el.classList.toggle('is-route-start', enabled && Boolean(city.origin));
      el.classList.toggle('is-route-end', enabled && !city.origin);
    }

    function clearRouteVisuals() {
      routeRequestId += 1;
      if (routeAbort) {
        try { routeAbort.abort(); } catch (error) { /* ignore */ }
        routeAbort = null;
      }
      routeLayer.clearLayers();
      routeState = 'idle';
      markers.forEach(function (item) {
        setEndpointClasses(item.city, false);
      });
    }

    function removeAllEndpointClasses() {
      markers.forEach(function (item) { setEndpointClasses(item.city, false); });
    }

    function getBaseZIndex(city) {
      return city.origin ? 1000 : (city.major ? 200 : 0);
    }

    function showPanel(city) {
      if (!panel) return;
      var isOrigin = Boolean(city.origin);
      if (panelTitle) panelTitle.textContent = city.name;
      if (panelRegion) panelRegion.textContent = city.region;
      if (panelText) {
        if (isOrigin) {
          panelText.textContent = 'Белгород — главная точка отправления. Организуем поездки по городу, области и междугородним направлениям по всей России. Уточнить возможность поездки можно у нашего менеджера.';
        } else if (city.custom) {
          panelText.textContent = 'Направление из Белгорода: ' + city.name + '. Уточнить возможность поездки можно у нашего менеджера.';
        } else {
          panelText.textContent = 'Поездки из Белгорода ' + city.to + '. Уточнить возможность поездки можно у нашего менеджера.';
        }
      }

      formLinks.forEach(function (link) {
        link.setAttribute('href', '#lead-form');
        link.setAttribute('data-route-city', city.name);
        link.setAttribute('data-route-to', isOrigin ? '' : (city.custom ? city.name : city.to));
        link.setAttribute('data-route-origin', isOrigin ? '1' : '0');
      });

      if (waLink) {
        var message;
        if (isOrigin) {
          message = 'Здравствуйте! Хочу уточнить возможность поездки из Белгорода.';
        } else if (city.custom) {
          message = 'Здравствуйте! Интересует поездка из Белгорода: ' + city.name + '. Подскажите, пожалуйста, возможность и стоимость.';
        } else {
          message = 'Здравствуйте! Интересует поездка из Белгорода ' + city.to + '. Подскажите, пожалуйста, возможность и стоимость.';
        }
        waLink.setAttribute('href', buildWhatsAppUrl(message));
      }

      // Для Белгорода блок маршрута не нужен; для города он обновится в startRouting()
      if (isOrigin) setRouteInfo('hidden', '', null, false);

      panel.hidden = false;
    }

    function clearSelection() {
      clearRouteVisuals();
      removeCustomMarker();
      activeCity = null;
      activeTrigger = null;
      hoverCity = null;
      updateMarkerClusters();
      setRouteInfo('hidden', '', null, false);
      markers.forEach(function (item) {
        var el = item.marker.getElement();
        if (el) el.classList.remove('is-active');
        item.marker.setZIndexOffset(getBaseZIndex(item.city));
      });
      root.classList.remove('is-selected');
      hidePanel();
      // Сбрасываем выбранный город в кнопках заказа, чтобы после возврата к обзору
      // они не подставляли в форму устаревшее направление.
      formLinks.forEach(function (link) {
        link.setAttribute('data-route-city', '');
        link.setAttribute('data-route-to', '');
        link.setAttribute('data-route-origin', '0');
      });
      refreshArcStyles();
      updateLabels();
    }

    function routePadding() {
      var narrow = mapEl.clientWidth < 768;
      if (narrow) {
        // Сверху справа находятся кнопки масштаба — оставляем место для конечной точки и подписи
        return { paddingTopLeft: [22, 94], paddingBottomRight: [28, 24] };
      }
      // Слева внизу открыта панель города, справа сверху — кнопки масштаба
      return { paddingTopLeft: [50, 40], paddingBottomRight: [76, 300] };
    }

    function drawRoute(city, coordinates, distance, duration) {
      var latlngs = [];
      for (var idx = 0; idx < coordinates.length; idx += 1) {
        var c = coordinates[idx];
        if (!Array.isArray(c) || c.length < 2) continue;
        latlngs.push([Number(c[1]), Number(c[0])]);
      }
      if (latlngs.length < 2) throw new Error('empty_geometry');

      // Упрощаем геометрию для быстрого рендера, сохраняя форму дорог
      var span = Math.hypot(city.lng - origin.lng, city.lat - origin.lat);
      var tolerance = span > 25 ? 0.025 : (span > 6 ? 0.012 : 0.004);
      var simplified = simplifyLine(latlngs, tolerance);
      if (simplified.length < 2) simplified = latlngs;

      routeLayer.clearLayers();

      // Тёмная подложка + мягкое золотое свечение + яркая контрастная линия маршрута
      var casing = L.polyline(simplified, {
        pane: 'routePane',
        renderer: routeRenderer,
        color: '#07090C',
        weight: 10,
        opacity: 0.78,
        lineCap: 'round',
        lineJoin: 'round',
        interactive: false,
        className: 'route-path-casing'
      });
      var glow = L.polyline(simplified, {
        pane: 'routePane',
        renderer: routeRenderer,
        color: '#E5C158',
        weight: 18,
        opacity: 0.3,
        lineCap: 'round',
        lineJoin: 'round',
        interactive: false,
        className: 'route-path-glow'
      });
      var core = L.polyline(simplified, {
        pane: 'routePane',
        renderer: routeRenderer,
        color: '#FFD86B',
        weight: 5.4,
        opacity: 1,
        lineCap: 'round',
        lineJoin: 'round',
        interactive: false,
        className: 'route-path'
      });
      routeLayer.addLayer(casing);
      routeLayer.addLayer(glow);
      routeLayer.addLayer(core);

      removeAllEndpointClasses();
      setEndpointClasses(origin, true);
      setEndpointClasses(city, true);

      var distanceText = formatApproxDistance(distance);
      var timeText = formatApproxDuration(duration);
      var metrics = (distanceText || timeText) ? { distanceText: distanceText, timeText: timeText } : null;

      routeState = 'success';
      setRouteInfo('success', 'Автомобильный маршрут по дорогам России построен', metrics, false);

      // Показываем маршрут целиком, не пряча его под панелью
      var bounds = L.latLngBounds(simplified);
      var pad = routePadding();
      pad.animate = !prefersReducedMotion();
      pad.duration = 0.8;
      map.fitBounds(bounds, pad);
    }

    function showRouteError(city, reason) {
      routeLayer.clearLayers();
      removeAllEndpointClasses();
      routeState = 'error';
      var message;
      if (reason === 'foreign') {
        message = city && city.custom
          ? 'Не удалось найти автомобильный маршрут по территории России до выбранного населённого пункта: все доступные варианты проходят через другие страны. Выберите другой населённый пункт или уточните возможность поездки у менеджера.'
          : 'Не удалось найти автомобильный маршрут по территории России: все доступные варианты проходят через другие страны. Выберите другой город или уточните возможность поездки у менеджера.';
      } else if (reason === 'unverified') {
        message = 'Не удалось проверить, проходит ли маршрут по территории России. Попробуйте повторить построение позже или уточните возможность поездки у менеджера.';
      } else {
        message = city && city.custom
          ? 'Не удалось построить автомобильный маршрут по дорогам до выбранного населённого пункта. Сервис маршрутизации временно недоступен или маршрут не найден. Попробуйте выбрать другой населённый пункт или повторить построение позже.'
          : 'Не удалось построить автомобильный маршрут по дорогам. Сервис маршрутизации временно недоступен или маршрут не найден. Уточните возможность поездки у менеджера или попробуйте позже.';
      }
      setRouteInfo('error', message, null, reason !== 'foreign');
    }

    function startRouting(city) {
      if (!city || city.origin) return;

      clearRouteVisuals();
      routeState = 'loading';
      setRouteInfo('loading', 'Строим автомобильный маршрут по дорогам…', '', false);

      var requestId = routeRequestId;
      var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      routeAbort = controller;

      var timeoutId = window.setTimeout(function () {
        if (controller) {
          try { controller.abort(); } catch (error) { /* ignore */ }
        }
      }, ROUTING_TIMEOUT_MS);

      // alternatives=true — просим OSRM вернуть запасные варианты, чтобы выбрать
      // маршрут, проходящий по территории России, если быстрый идёт через другие страны.
      var url = ROUTING_URL +
        origin.lng + ',' + origin.lat + ';' +
        city.lng + ',' + city.lat +
        '?overview=full&geometries=geojson&steps=false&alternatives=true';

      var options = { headers: { 'Accept': 'application/json' } };
      if (controller) options.signal = controller.signal;

      fetch(url, options)
        .then(function (response) {
          if (!response.ok) throw new Error('routing_http_' + response.status);
          return response.json();
        })
        .then(function (payload) {
          window.clearTimeout(timeoutId);
          if (requestId !== routeRequestId) return; // запрос устарел (выбран другой город / закрыта панель)
          if (routeAbort === controller) routeAbort = null;

          if (!payload || payload.code !== 'Ok' || !Array.isArray(payload.routes) || !payload.routes.length) {
            throw new Error('route_not_found');
          }
          if (!russiaBorder) throw new Error('border_unavailable');

          // Проверяем каждый вариант по фактической геометрии: маршрут должен проходить
          // по территории России (допускаются лишь небольшие пограничные погрешности).
          var selected = null;
          var hadForeign = false;
          for (var r = 0; r < payload.routes.length; r += 1) {
            var candidate = payload.routes[r];
            var candidateCoords = candidate && candidate.geometry && candidate.geometry.coordinates;
            if (!Array.isArray(candidateCoords) || candidateCoords.length < 2) continue;
            if (!russiaBorder.isRouteInside(candidateCoords)) {
              hadForeign = true;
              continue;
            }
            var candidateDistance = Number(candidate.distance);
            var candidateDuration = Number(candidate.duration);
            if (!isFinite(candidateDistance) || !isFinite(candidateDuration) || candidateDistance <= 0 || candidateDuration <= 0) continue;
            if (!selected || candidateDuration < selected.duration || (candidateDuration === selected.duration && candidateDistance < selected.distance)) {
              selected = { coordinates: candidateCoords, distance: candidateDistance, duration: candidateDuration };
            }
          }
          if (!selected) {
            throw new Error(hadForeign ? 'route_foreign' : 'route_not_found');
          }

          drawRoute(city, selected.coordinates, selected.distance, selected.duration);
        })
        .catch(function (error) {
          window.clearTimeout(timeoutId);
          if (requestId !== routeRequestId) return; // отменённый предыдущий запрос — не показываем ошибку
          if (routeAbort === controller) routeAbort = null;
          var code = error && error.message;
          var reason = code === 'route_foreign' ? 'foreign' : (code === 'border_unavailable' ? 'unverified' : 'unavailable');
          showRouteError(city, reason);
        });
    }

    function selectCity(city) {
      if (!city) return;

      // При выборе города на карте прячем открытые результаты поиска
      if (!city.custom && searchResults && !searchResults.hidden) {
        hideSearchResults();
        if (searchStatus && !searchStatus.classList.contains('is-error')) setSearchStatus('idle', '');
      }

      if (activeCity === city) {
        if (!city.origin && routeState === 'error') {
          hoverCity = null;
          refreshArcStyles();
          startRouting(city);
        } else {
          showPanel(city);
        }
        return;
      }

      // Сбрасываем предыдущий маршрут и активные классы
      clearRouteVisuals();
      // Населенный пункт из поиска получает собственный маркер на карте;
      // при выборе города из списка административных центров его убираем.
      if (city.custom) {
        addCustomMarker(city);
      } else {
        removeCustomMarker();
      }
      activeCity = city;
      hoverCity = null;
      activeTrigger = city._marker.getElement();
      var isOrigin = Boolean(city.origin);
      updateMarkerClusters();

      markers.forEach(function (item) {
        var el = item.marker.getElement();
        if (el) el.classList.remove('is-active');
        if (item.city === city) {
          if (el) el.classList.add('is-active');
          item.marker.setZIndexOffset(3000);
        } else {
          item.marker.setZIndexOffset(getBaseZIndex(item.city));
        }
      });

      root.classList.add('is-selected');
      refreshArcStyles();
      showPanel(city);
      updateLabels();

      if (!isOrigin) {
        startRouting(city);
      } else {
        setRouteInfo('hidden', '', null, false);
      }

      // На смартфонах подсказка находится под картой — прокручиваем к ней,
      // если она оказалась за пределами экрана.
      if (panel && window.innerWidth <= 767) {
        window.setTimeout(function () {
          if (panel.hidden) return;
          try {
            panel.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'nearest' });
          } catch (error) { /* старые браузеры */ }
        }, 80);
      }
    }

    // ---------- Поиск населённых пунктов ----------

    function updateSearchClear() {
      var hasValue = Boolean(searchInput && normalizeSearchQuery(searchInput.value));
      if (searchClear) searchClear.hidden = !hasValue;
      if (searchInput && searchInput.closest) {
        var field = searchInput.closest('.route-search__field');
        if (field) field.classList.toggle('has-value', hasValue);
      }
    }

    function setSearchLoading(isLoading) {
      if (searchSpinner) searchSpinner.hidden = !isLoading;
      if (searchInput) searchInput.setAttribute('aria-busy', isLoading ? 'true' : 'false');
      if (searchBox) searchBox.classList.toggle('is-loading', Boolean(isLoading));
    }

    function setSearchStatus(kind, text) {
      if (!searchStatus) return;
      searchStatus.hidden = !text;
      searchStatus.textContent = text || '';
      searchStatus.classList.toggle('is-error', kind === 'error');
    }

    function hideSearchResults() {
      searchPlaces = [];
      searchActiveIndex = -1;
      if (searchResults) {
        searchResults.hidden = true;
        if (searchResults.replaceChildren) searchResults.replaceChildren();
        else searchResults.innerHTML = '';
      }
      if (searchInput) {
        searchInput.setAttribute('aria-expanded', 'false');
        searchInput.removeAttribute('aria-activedescendant');
      }
    }

    function setSearchActive(index) {
      if (!searchPlaces.length) {
        searchActiveIndex = -1;
        return;
      }
      if (index < 0) searchActiveIndex = searchPlaces.length - 1;
      else if (index >= searchPlaces.length) searchActiveIndex = 0;
      else searchActiveIndex = index;
      if (!searchResults) return;
      var options = searchResults.querySelectorAll('.route-search__option');
      Array.prototype.forEach.call(options, function (option, idx) {
        var active = idx === searchActiveIndex;
        option.classList.toggle('is-active', active);
        option.setAttribute('aria-selected', active ? 'true' : 'false');
        if (active) {
          if (searchInput) searchInput.setAttribute('aria-activedescendant', option.id);
          if (typeof option.scrollIntoView === 'function') {
            try { option.scrollIntoView({ block: 'nearest' }); } catch (error) { /* ignore */ }
          }
        }
      });
    }

    function abortSearchRequest() {
      searchRequestSeq += 1;
      if (searchAbort) {
        try { searchAbort.abort(); } catch (error) { /* ignore */ }
        searchAbort = null;
      }
    }

    function showSearchResults(query, items) {
      hideSearchResults();
      if (!searchResults) return;
      searchPlaces = items;
      if (!items.length) {
        setSearchStatus('empty', 'По запросу «' + query + '» ничего не найдено. Попробуйте изменить название или проверить написание.');
        return;
      }
      items.forEach(function (place, index) {
        var option = document.createElement('button');
        option.type = 'button';
        option.className = 'route-search__option';
        option.id = 'route-search-option-' + index;
        option.setAttribute('role', 'option');
        option.setAttribute('aria-selected', 'false');
        option.setAttribute('tabindex', '-1');
        option.setAttribute('data-search-index', String(index));
        option.innerHTML = '<span class="route-search__option-pin" aria-hidden="true"><svg class="icon" focusable="false"><use href="#i-pin"></use></svg></span>' +
          '<span class="route-search__option-text"><strong class="route-search__option-name">' + escapeHtml(place.name) + '</strong><span class="route-search__option-region">' + escapeHtml(place.regionLine) + '</span></span>' +
          '<span class="route-search__option-type">' + escapeHtml(place.typeLabel) + '</span>';
        option.addEventListener('click', function () { chooseSearchPlace(place); });
        searchResults.appendChild(option);
      });
      searchResults.hidden = false;
      if (searchInput) searchInput.setAttribute('aria-expanded', 'true');
      setSearchStatus('results', items.length > 1
        ? 'Найдено несколько населённых пунктов — выберите подходящий.'
        : 'Найден 1 населённый пункт — нажмите, чтобы построить маршрут.');
    }

    function chooseSearchPlace(place) {
      if (!place) return;
      window.clearTimeout(searchTimer);
      searchTimer = null;
      abortSearchRequest();
      setSearchLoading(false);
      hideSearchResults();
      setSearchStatus('idle', '');
      if (searchInput) searchInput.value = place.name;
      updateSearchClear();

      // Если выбран сам Белгород — показываем точку отправления без маршрута
      if (normalizeMatchText(place.name) === normalizeMatchText(origin.name) && Math.abs(place.lat - origin.lat) < 0.5 && Math.abs(place.lng - origin.lng) < 0.5) {
        selectCity(origin);
        return;
      }

      selectCity({
        name: place.name,
        to: place.name,
        region: place.regionLine,
        lat: place.lat,
        lng: place.lng,
        origin: false,
        major: false,
        custom: true
      });
    }

    function runSearch(query, queryKey) {
      var seq = searchRequestSeq;
      lastGeocodeAt = Date.now();
      var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      searchAbort = controller;
      var timeoutId = window.setTimeout(function () {
        if (controller) {
          try { controller.abort(); } catch (error) { /* ignore */ }
        }
      }, GEOCODER.timeoutMs);

      setSearchLoading(true);
      setSearchStatus('hint', 'Ищем населённые пункты…');

      fetchGeocode(query, controller ? controller.signal : undefined)
        .then(function (items) {
          window.clearTimeout(timeoutId);
          if (seq !== searchRequestSeq) return;
          searchAbort = null;
          writeGeocodeCache(queryKey, items);
          setSearchLoading(false);
          if (searchInput && cacheKeyForQuery(searchInput.value) === queryKey) {
            showSearchResults(query, items);
          }
        })
        .catch(function () {
          window.clearTimeout(timeoutId);
          if (seq !== searchRequestSeq) return;
          searchAbort = null;
          setSearchLoading(false);
          hideSearchResults();
          setSearchStatus('error', 'Не удалось выполнить поиск населённых пунктов. Проверьте подключение к интернету и попробуйте ещё раз.');
        });
    }

    function scheduleSearch(immediate) {
      if (!searchInput) return;
      var query = normalizeSearchQuery(searchInput.value);
      updateSearchClear();
      window.clearTimeout(searchTimer);
      searchTimer = null;
      abortSearchRequest();
      setSearchLoading(false);

      if (!query) {
        hideSearchResults();
        setSearchStatus('idle', '');
        return;
      }

      if (query.length < GEOCODER.minQueryLength) {
        hideSearchResults();
        setSearchStatus('hint', 'Введите минимум ' + GEOCODER.minQueryLength + ' символа названия — например, «Орёл» или «Губкин».');
        return;
      }

      var queryKey = cacheKeyForQuery(query);
      var cached = readGeocodeCache(queryKey);
      if (cached) {
        hideSearchResults();
        showSearchResults(query, cached);
        return;
      }

      hideSearchResults();
      setSearchLoading(true);
      setSearchStatus('hint', 'Ищем населённые пункты…');

      var delay = immediate ? 0 : GEOCODER.debounceMs;
      var wait = Math.max(delay, lastGeocodeAt + GEOCODER.minIntervalMs - Date.now());

      searchTimer = window.setTimeout(function () {
        searchTimer = null;
        if (!searchInput || cacheKeyForQuery(searchInput.value) !== queryKey) return;
        var fresh = readGeocodeCache(queryKey);
        if (fresh) {
          setSearchLoading(false);
          showSearchResults(query, fresh);
          return;
        }
        runSearch(query, queryKey);
      }, Math.max(0, wait));
    }

    function clearSearchInput() {
      window.clearTimeout(searchTimer);
      searchTimer = null;
      abortSearchRequest();
      setSearchLoading(false);
      hideSearchResults();
      setSearchStatus('idle', '');
      if (searchInput) searchInput.value = '';
      updateSearchClear();
    }

    function initSearch() {
      if (!searchBox || !searchInput || !searchResults) return;

      searchInput.addEventListener('input', function () {
        if (searchComposing) return;
        scheduleSearch(false);
      });

      searchInput.addEventListener('compositionstart', function () { searchComposing = true; });
      searchInput.addEventListener('compositionend', function () {
        searchComposing = false;
        scheduleSearch(false);
      });

      searchInput.addEventListener('keydown', function (event) {
        if (event.isComposing || searchComposing) return;
        if (event.key === 'ArrowDown') {
          if (searchPlaces.length) {
            event.preventDefault();
            setSearchActive(searchActiveIndex + 1);
          }
        } else if (event.key === 'ArrowUp') {
          if (searchPlaces.length) {
            event.preventDefault();
            setSearchActive(searchActiveIndex - 1);
          }
        } else if (event.key === 'Enter') {
          event.preventDefault();
          if (searchPlaces.length) {
            if (searchActiveIndex >= 0) {
              chooseSearchPlace(searchPlaces[searchActiveIndex]);
            } else if (searchPlaces.length === 1) {
              chooseSearchPlace(searchPlaces[0]);
            } else {
              setSearchActive(0);
            }
          } else {
            scheduleSearch(true);
          }
        } else if (event.key === 'Escape') {
          if (searchPlaces.length || (searchResults && !searchResults.hidden)) {
            event.preventDefault();
            event.stopPropagation();
            hideSearchResults();
            setSearchStatus('idle', '');
          } else if (searchInput.value) {
            event.preventDefault();
            event.stopPropagation();
            clearSearchInput();
          }
        }
      });

      if (searchSubmit) {
        searchSubmit.addEventListener('click', function () {
          scheduleSearch(true);
          searchInput.focus();
        });
      }

      if (searchClear) {
        searchClear.addEventListener('click', function () {
          var wasCustom = Boolean(activeCity && activeCity.custom);
          clearSearchInput();
          if (wasCustom) {
            clearSelection();
            fitRussia(true);
          }
          searchInput.focus();
        });
      }

      // Клик вне поиска закрывает выпадающий список результатов
      document.addEventListener('click', function (event) {
        if (!searchBox.contains(event.target) && searchResults && !searchResults.hidden) {
          hideSearchResults();
          if (searchStatus && !searchStatus.classList.contains('is-error')) setSearchStatus('idle', '');
        }
      });
    }

    initSearch();

    // ---------- Кнопки управления ----------

    function markerBounds() {
      return L.latLngBounds(cities.map(function (c) { return [c.lat, c.lng]; }));
    }

    function fitPadding() {
      var narrow = mapEl.clientWidth < 640;
      return {
        paddingTopLeft: [narrow ? 10 : 46, narrow ? 12 : 30],
        paddingBottomRight: [narrow ? 10 : 46, narrow ? 12 : 30]
      };
    }

    function fitRussia(animate) {
      var opts = fitPadding();
      opts.animate = Boolean(animate) && !prefersReducedMotion();
      opts.duration = 0.8;
      map.fitBounds(markerBounds(), opts);
    }

    function goToOverview() {
      clearSearchInput();
      clearSelection();
      fitRussia(true);
    }

    if (homeBtn) {
      homeBtn.addEventListener('click', function () {
        clearSearchInput();
        clearSelection();
        var target = [origin.lat, origin.lng];
        if (prefersReducedMotion()) {
          map.setView(target, 6.5, { animate: false });
        } else {
          map.flyTo(target, 6.5, { duration: 0.9 });
        }
      });
    }

    if (fitBtn) fitBtn.addEventListener('click', goToOverview);
    if (overviewBtn) overviewBtn.addEventListener('click', goToOverview);

    if (routeRetry) {
      routeRetry.addEventListener('click', function () {
        if (activeCity && !activeCity.origin) startRouting(activeCity);
      });
    }

    if (panelClose) {
      panelClose.addEventListener('click', function () {
        var trigger = activeTrigger;
        var wasCustom = Boolean(activeCity && activeCity.custom);
        clearSelection();
        if (wasCustom) clearSearchInput();
        if (trigger && document.contains(trigger)) {
          try { trigger.focus({ preventScroll: true }); } catch (error) { trigger.focus(); }
        }
      });
    }

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && panel && !panel.hidden) {
        var trigger = activeTrigger;
        var wasCustom = Boolean(activeCity && activeCity.custom);
        clearSelection();
        if (wasCustom) clearSearchInput();
        if (trigger && document.contains(trigger)) {
          try { trigger.focus({ preventScroll: true }); } catch (error) { trigger.focus(); }
        }
      }
    });

    map.on('click', function () {
      if (activeCity) {
        var wasCustom = Boolean(activeCity.custom);
        clearSelection();
        if (wasCustom) clearSearchInput();
      }
    });

    // «Уточнить поездку» / «Заказать поездку»: подставляем выбранный город в существующую
    // форму заявки (на контактах — быстрая форма #quick-to, на главной — #lead-to)
    // и даём main.js плавно прокрутить к #lead-form.
    formLinks.forEach(function (link) {
      link.addEventListener('click', function () {
        var isOrigin = link.getAttribute('data-route-origin') === '1';
        var cityName = link.getAttribute('data-route-city') || '';
        if (isOrigin || !cityName) return;

        var toInput = document.getElementById('quick-to') || document.getElementById('lead-to');
        if (toInput) {
          toInput.value = cityName;
          toInput.dispatchEvent(new Event('input', { bubbles: true }));
        }

        var commentInput = document.getElementById('quick-comment') || document.getElementById('lead-comment');
        if (commentInput) {
          var existing = commentInput.value.trim();
          if (!existing || existing.indexOf('Интересует направление:') === 0) {
            commentInput.value = 'Интересует направление: Белгород — ' + cityName + '.';
            commentInput.dispatchEvent(new Event('input', { bubbles: true }));
          }
        }
      });
    });

    map.on('zoomend', function () {
      syncTileState();
      refreshArcStyles();
      updateMarkerClusters();
      updateLabels();
    });
    map.on('moveend', function () {
      updateMarkerClusters();
      updateLabels();
    });

    var resizeTimer = null;
    window.addEventListener('resize', function () {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(function () {
        map.invalidateSize();
        updateMarkerClusters();
        updateLabels();
      }, 140);
    });

    // Начальный вид: вся Россия
    fitRussia(false);

    function markRegionPaths() {
      var paths = root.querySelectorAll('.leaflet-base-pane path');
      Array.prototype.forEach.call(paths, function (pathEl) {
        if (pathEl.getAttribute('fill') === 'none' && !pathEl.classList.contains('country-boundary')) {
          pathEl.classList.add('region-boundary');
        }
      });
    }

    window.requestAnimationFrame(function () {
      map.invalidateSize();
      syncTileState();
      refreshArcStyles();
      updateMarkerClusters();
      updateLabels();
      markRegionPaths();
      if (loadingEl) loadingEl.classList.add('is-hidden');
    });

    window.addEventListener('load', function () {
      map.invalidateSize();
      syncTileState();
      updateMarkerClusters();
      updateLabels();
      if (loadingEl) loadingEl.classList.add('is-hidden');
    });
  }

  // ---------- Ленивая загрузка Leaflet для карты ниже первого экрана ----------

  var leafletLoaderPromise = null;

  // На странице контактов Leaflet подключён статически, а на главной карта находится
  // ниже первого экрана, поэтому библиотека и данные загружаются при приближении к секции.
  function loadLeaflet() {
    if (window.L) return Promise.resolve();
    if (leafletLoaderPromise) return leafletLoaderPromise;

    leafletLoaderPromise = new Promise(function (resolve, reject) {
      var cssHref = 'assets/vendor/leaflet/leaflet.css';
      var jsSrc = 'assets/vendor/leaflet/leaflet.js';

      var link = document.querySelector('link[data-leaflet-loader]');
      if (!link) {
        link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = cssHref;
        link.setAttribute('data-leaflet-loader', 'css');
        document.head.appendChild(link);
      }

      var script = document.querySelector('script[data-leaflet-loader]');
      var jsDone = false;
      var cssDone = false;
      var failed = false;

      function maybeResolve() {
        if (!failed && jsDone && cssDone) resolve();
      }

      if (window.L) {
        jsDone = true;
      } else if (script) {
        script.addEventListener('load', function () { jsDone = true; maybeResolve(); });
        script.addEventListener('error', function () { failed = true; reject(new Error('leaflet_load_failed')); });
        if (script.getAttribute('data-loaded') === '1') jsDone = true;
      } else {
        script = document.createElement('script');
        script.src = jsSrc;
        script.async = true;
        script.setAttribute('data-leaflet-loader', 'js');
        script.addEventListener('load', function () {
          script.setAttribute('data-loaded', '1');
          jsDone = true;
          maybeResolve();
        });
        script.addEventListener('error', function () { failed = true; reject(new Error('leaflet_load_failed')); });
        document.head.appendChild(script);
      }

      if (link.getAttribute('data-loaded') === '1' || link.sheet) {
        cssDone = true;
      } else {
        link.addEventListener('load', function () {
          link.setAttribute('data-loaded', '1');
          cssDone = true;
          maybeResolve();
        });
        link.addEventListener('error', function () { failed = true; reject(new Error('leaflet_css_failed')); });
      }

      maybeResolve();
    });

    return leafletLoaderPromise;
  }

  function boot() {
    var mapEl = document.getElementById('route-map');
    if (!mapEl) return;

    var root = mapEl.closest ? mapEl.closest('[data-route-map]') : null;
    if (!root) root = mapEl.parentNode;
    var loadingEl = root.querySelector ? root.querySelector('[data-map-loading]') : null;
    var isLazy = Boolean(root.hasAttribute && root.hasAttribute('data-map-lazy'));
    var started = false;

    function start() {
      if (started) return;
      started = true;

      var leafletReady;
      if (window.L) {
        leafletReady = Promise.resolve();
      } else if (isLazy) {
        leafletReady = loadLeaflet();
      } else {
        leafletReady = Promise.reject(new Error('leaflet_not_loaded'));
      }

      leafletReady
        .then(function () {
          if (typeof window.L === 'undefined') throw new Error('leaflet_not_loaded');
          return Promise.all([
            fetchJson(ROUTES_URL),
            fetchJson(BASEMAP_URL).catch(function () { return null; }),
            fetchJson(RUSSIA_BORDER_URL).catch(function () { return null; })
          ]);
        })
        .then(function (results) {
          initMap(mapEl, root, results[0], results[1], results[2]);
          mapEl.setAttribute('data-map-ready', '1');
        })
        .catch(function (error) {
          var code = error && error.message;
          var isLeafletError = code === 'leaflet_not_loaded' || code === 'leaflet_load_failed' || code === 'leaflet_css_failed';
          showLoadError(
            root,
            loadingEl,
            isLeafletError
              ? 'Не удалось загрузить библиотеку карты. Обновите страницу и попробуйте снова.'
              : 'Не удалось загрузить карту направлений. Обновите страницу или напишите нам в WhatsApp — подскажем маршрут.'
          );
        });
    }

    if (isLazy && 'IntersectionObserver' in window) {
      // Инициализируем карту заранее — за 600px до попадания секции в экран,
      // чтобы к моменту просмотра она уже была готова.
      var lazyObserver = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            lazyObserver.disconnect();
            start();
          }
        });
      }, { rootMargin: '600px 0px' });
      lazyObserver.observe(mapEl);
    } else {
      start();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
