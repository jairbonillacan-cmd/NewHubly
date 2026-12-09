"use client";
import type { Brand } from "@hubly/application";
import { ClientesPanel, type MarcaFormValores, type MarcaItem, type MarcaResumenMedio, type MarcaResumenPieza } from "@hubly/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { createBrandAction, loadBrandMediaLibraryAction, loadBrandsOverviewAction, loadContentSnapshotAction, updateBrandAction } from "../../actions/content";
import { createLatestWins } from "../latest-wins";

export interface ClientesScreenProps {
  workspaceId: string;
  currentUserId: string;
  /** En un espacio personal no hay equipo: no se ofrece cambiar la visibilidad (igual que en el calendario). */
  workspaceKind: "personal" | "agency";
  /** Avisa al contenedor cuando cambian las marcas para mantener al día `Ctrl+K` y los distintivos de Hoy. */
  onMarcasCambio?: ((brands: Brand[]) => void) | undefined;
}

/** Ningún indicador de carga antes de ~300 ms (docs/diseno/movimiento.md, regla 4). */
const INDICADOR_DELAY_MS = 300;

export function toMarcaItem(brand: Brand, currentUserId: string): MarcaItem {
  return {
    id: brand.id, nombre: brand.name, color: brand.color, visibilidad: brand.visibility,
    archivada: brand.archivedAt !== null, esMia: brand.createdBy === currentUserId,
  };
}

/** Activas primero y luego archivadas, cada grupo por nombre (mismo orden que el servidor). */
export function ordenarMarcas(marcas: MarcaItem[]): MarcaItem[] {
  return [...marcas].sort((a, b) => Number(a.archivada) - Number(b.archivada) || a.nombre.localeCompare(b.nombre, "es"));
}

/** Enlace al calendario filtrado por la marca (el filtro `marca` vive en la URL del calendario, #196). */
export const calendarioDeMarca = (id: string) => `/calendario?marca=${encodeURIComponent(id)}`;
export const contenidoDePieza = (pieceId: string) => `/contenido?pieza=${encodeURIComponent(pieceId)}`;

/**
 * Clientes (Fase 2 + Diseño v2): las marcas del espacio del piloto (ADR 0011) con piezas y medios reales en el lobby.
 * Si el espacio cambia, el componente se monta de nuevo (key) y nunca muestra marcas del anterior.
 */
export function ClientesScreen({ workspaceId, currentUserId, workspaceKind, onMarcasCambio }: ClientesScreenProps) {
  const [marcas, setMarcas] = useState<MarcaItem[] | null>(null);
  const [piezas, setPiezas] = useState<MarcaResumenPieza[] | undefined>(undefined);
  const [medios, setMedios] = useState<MarcaResumenMedio[] | undefined>(undefined);
  const rawBrandsRef = useRef<Map<string, Brand>>(new Map());
  const [puedeGestionar, setPuedeGestionar] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cargando, setCargando] = useState(false);
  const [indicador, setIndicador] = useState(false);
  const [reintento, setReintento] = useState(0);
  const latestWins = useRef(createLatestWins());
  const archivando = useRef(new Set<string>());

  useEffect(() => {
    setCargando(true);
    void latestWins.current(async (isCurrent) => {
      const snapshotPromise = typeof loadContentSnapshotAction === "function"
        ? Promise.resolve(loadContentSnapshotAction(workspaceId, { limit: 200 })).catch(() => null)
        : Promise.resolve(null);
      const mediaPromise = typeof loadBrandMediaLibraryAction === "function"
        ? Promise.resolve(loadBrandMediaLibraryAction(workspaceId, { usage: "all", includeArchived: false })).catch(() => null)
        : Promise.resolve(null);
      const [result, snapResult, mediaResult] = await Promise.all([
        loadBrandsOverviewAction(workspaceId).catch(() => null),
        snapshotPromise,
        mediaPromise,
      ]);
      if (!isCurrent()) return;
      if (result?.ok) {
        rawBrandsRef.current = new Map(result.data.brands.map((brand) => [brand.id, brand]));
        setMarcas(result.data.brands.map((brand) => toMarcaItem(brand, currentUserId)));
        setPuedeGestionar(result.data.canManage);
        setError(null);
        if (snapResult?.ok) {
          setPiezas(snapResult.data.pieces.map((p) => ({
            id: p.id,
            titulo: p.title,
            marcaId: p.brandId,
            canal: p.channel,
            estado: p.status,
            fecha: p.plannedDate,
            hora: p.plannedTime,
            campana: p.campaign,
          })));
        }
        if (mediaResult?.ok) {
          setMedios(mediaResult.data.assets.map((m) => ({
            id: m.id,
            brandId: m.brandId,
            fileName: m.fileName,
            mimeType: m.mimeType,
            byteSize: m.byteSize,
            usageCount: m.usageCount,
            url: m.url,
            archived: m.archivedAt !== null,
          })));
        }
      } else {
        setError(result && !result.ok ? result.message : "No se pudieron cargar las marcas.");
      }
    }, () => setCargando(false));
  }, [workspaceId, currentUserId, reintento]);

  useEffect(() => {
    if (!cargando) { setIndicador(false); return; }
    const timer = setTimeout(() => setIndicador(true), INDICADOR_DELAY_MS);
    return () => clearTimeout(timer);
  }, [cargando]);

  const reemplazar = useCallback((brand: Brand) => {
    rawBrandsRef.current.set(brand.id, brand);
    onMarcasCambio?.([...rawBrandsRef.current.values()]);
    const item = toMarcaItem(brand, currentUserId);
    setMarcas((prev) => ordenarMarcas([...(prev ?? []).filter((m) => m.id !== item.id), item]));
  }, [currentUserId, onMarcasCambio]);

  const onCrear = useCallback(async (valores: MarcaFormValores) => {
    const result = await createBrandAction(workspaceId, { name: valores.nombre, color: valores.color, visibility: valores.visibilidad });
    if (!result.ok) return result.message;
    reemplazar(result.data);
    setError(null);
    return null;
  }, [workspaceId, reemplazar]);

  const onEditar = useCallback(async (id: string, valores: MarcaFormValores) => {
    const actual = marcas?.find((m) => m.id === id);
    // La visibilidad solo viaja si cambió: el servidor rechaza que alguien que no creó la marca la toque.
    const cambiaVisibilidad = actual !== undefined && actual.visibilidad !== valores.visibilidad;
    const result = await updateBrandAction(workspaceId, {
      brandId: id, name: valores.nombre, color: valores.color, ...(cambiaVisibilidad ? { visibility: valores.visibilidad } : {}),
    });
    if (!result.ok) return result.message;
    reemplazar(result.data);
    setError(null);
    return null;
  }, [workspaceId, marcas, reemplazar]);

  // Archivar casi nunca falla: cambia al instante y, si el servidor falla, se revierte y se explica (movimiento.md, regla 1).
  const onArchivar = useCallback((id: string, archivar: boolean) => {
    if (archivando.current.has(id)) return;
    archivando.current.add(id);
    setMarcas((prev) => prev && ordenarMarcas(prev.map((m) => (m.id === id ? { ...m, archivada: archivar } : m))));
    void updateBrandAction(workspaceId, { brandId: id, archived: archivar })
      .catch(() => null)
      .then((result) => {
        if (result?.ok) { reemplazar(result.data); setError(null); return; }
        setMarcas((prev) => prev && ordenarMarcas(prev.map((m) => (m.id === id ? { ...m, archivada: !archivar } : m))));
        setError(result && !result.ok ? result.message : `No se pudo ${archivar ? "archivar" : "restaurar"} la marca. Inténtalo de nuevo.`);
      })
      .finally(() => { archivando.current.delete(id); });
  }, [workspaceId, reemplazar]);

  return (
    <ClientesPanel
      marcas={marcas}
      piezas={piezas}
      medios={medios}
      puedeGestionar={puedeGestionar}
      puedeCompartir={workspaceKind === "agency"}
      error={error}
      cargando={indicador}
      onReintentar={() => setReintento((n) => n + 1)}
      onCrear={onCrear}
      onEditar={onEditar}
      onArchivar={onArchivar}
      calendarioHref={calendarioDeMarca}
      contenidoPiezaHref={contenidoDePieza}
      contenidoHref="/contenido"
    />
  );
}
