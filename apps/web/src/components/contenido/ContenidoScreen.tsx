"use client";

import {
  BRAND_MEDIA_WORKSPACE_MAX_BYTES,
  BRAND_MEDIA_WORKSPACE_MAX_COUNT,
  canDeleteBrandMediaAsset,
  canDeleteContentComment,
  canRoleWrite,
  contentPiecePermissions,
  getNextContentStatuses,
  type Brand,
  type BrandMediaWorkspaceUsage,
  type ContentPiece,
  type ContentPieceComment,
  type ContentPieceEvent,
  type ContentPieceMediaLink,
  type ContentWorkspaceSnapshot,
} from "@hubly/application";
import {
  ContenidoPanel,
  PiezaFormDialog,
  ROLE_LABEL,
  type CalendarioEstadoPieza,
  type ContenidoComentarioItem,
  type ContenidoEdicionPayload,
  type ContenidoMedioItem,
  type ContenidoPiezaItem,
  type ContenidoSubidaMedioInput,
  type ContenidoUsoFiltro,
  type PiezaFormValores,
} from "@hubly/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  attachPieceMediaAction,
  createContentCommentAction,
  createContentPieceAction,
  deleteBrandMediaAssetAction,
  deleteContentCommentAction,
  deleteContentPieceAction,
  detachPieceMediaAction,
  loadBrandMediaLibraryAction,
  loadContentPieceDetailAction,
  loadContentSnapshotAction,
  rescheduleContentPieceAction,
  transitionContentPieceStatusAction,
  updateBrandMediaAssetAction,
  updateContentPieceAction,
  type ContentActionResult,
} from "../../actions/content";
import { buildContentExportUrl } from "../../lib/content-export";
import type { BrandMediaAssetWithUrls } from "../../server/composition/brand-media";
import { crearPiezaInput, describirEvento, valoresNuevaPieza } from "../calendario/pieza-edicion";
import { createIndicadorCarga } from "../indicador-carga";
import { createLatestWins } from "../latest-wins";
import { uploadBrandMediaFile } from "./brand-media-upload";

export interface ContenidoScreenProps {
  workspaceId: string;
  todayDate: string;
  currentUserId: string;
  workspaceKind: "personal" | "agency";
  initialPieceId?: string | null | undefined;
  onContenidoCambio?: (() => void) | undefined;
}

type PieceMediaWithUrls = Omit<ContentPieceMediaLink, "asset"> & { asset: BrandMediaAssetWithUrls };

interface PieceDetailState {
  piece: ContentPiece;
  events: ContentPieceEvent[];
  comments: ContentPieceComment[];
  media: PieceMediaWithUrls[];
}

const FALLO_RED = "No se pudo completar la acción. Revisa tu conexión e inténtalo de nuevo.";

const intentar = <T,>(accion: Promise<ContentActionResult<T>>): Promise<ContentActionResult<T>> =>
  accion.catch(() => ({ ok: false, code: "INTERNAL", message: FALLO_RED }));

function buildMemberNames(members: ContentWorkspaceSnapshot["members"], currentUserId: string): Map<string, string> {
  const sinNombre = new Map<string, number>();
  const porRol = members.reduce(
    (cuenta, m) => (m.userId !== currentUserId && !m.displayName?.trim() && !m.email ? cuenta.set(m.role, (cuenta.get(m.role) ?? 0) + 1) : cuenta),
    new Map<string, number>(),
  );
  return new Map(members.map((member) => {
    if (member.userId === currentUserId) return [member.userId, "Tú"];
    const nombre = member.displayName?.trim() || member.email?.split("@")[0];
    if (nombre) return [member.userId, nombre];
    const n = (sinNombre.get(member.role) ?? 0) + 1;
    sinNombre.set(member.role, n);
    return [member.userId, `Persona del equipo · ${ROLE_LABEL[member.role]}${(porRol.get(member.role) ?? 0) > 1 ? ` ${n}` : ""}`];
  }));
}

function readPieceIdFromUrl(): string | null {
  if (typeof window === "undefined") return null;
  const raw = new URLSearchParams(window.location.search).get("pieza");
  return raw && raw.trim() ? raw.trim() : null;
}

function writePieceIdInUrl(pieceId: string | null) {
  if (typeof window === "undefined") return;
  const params = new URLSearchParams(window.location.search);
  if (pieceId) params.set("pieza", pieceId);
  else params.delete("pieza");
  const qs = params.toString();
  window.history.replaceState(window.history.state, "", `${window.location.pathname}${qs ? `?${qs}` : ""}`);
}

export function ContenidoScreen({
  workspaceId, todayDate, currentUserId, workspaceKind, initialPieceId, onContenidoCambio,
}: ContenidoScreenProps) {
  const [snapshot, setSnapshot] = useState<ContentWorkspaceSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cargando, setCargando] = useState(false);
  const [indicador, setIndicador] = useState(false);
  const [reintento, setReintento] = useState(0);

  const [selectedId, setSelectedId] = useState<string | null>(() => initialPieceId ?? readPieceIdFromUrl());
  const [detalle, setDetalle] = useState<PieceDetailState | null>(null);
  const [conflictoVersion, setConflictoVersion] = useState(false);
  const [detalleTick, setDetalleTick] = useState(0);

  const [medios, setMedios] = useState<BrandMediaAssetWithUrls[] | null>(null);
  const [usoMedios, setUsoMedios] = useState<BrandMediaWorkspaceUsage | null>(null);
  const [mediosError, setMediosError] = useState<string | null>(null);
  const [mediosFiltroMarca, setMediosFiltroMarca] = useState<string | null>(null);
  const [mediosFiltroUso, setMediosFiltroUso] = useState<ContenidoUsoFiltro>("all");
  const [mediosArchivados, setMediosArchivados] = useState(false);
  const [mediosTick, setMediosTick] = useState(0);

  const [creandoOpen, setCreandoOpen] = useState(false);
  const [creandoGuardando, setCreandoGuardando] = useState(false);
  const [creandoError, setCreandoError] = useState<string | null>(null);

  const snapshotLatest = useRef(createLatestWins());
  const detalleLatest = useRef(createLatestWins());
  const mediosLatest = useRef(createLatestWins());
  const controlIndicador = useRef<ReturnType<typeof createIndicadorCarga> | null>(null);

  useEffect(() => {
    const control = createIndicadorCarga(setIndicador);
    controlIndicador.current = control;
    return () => control.destruir();
  }, []);
  useEffect(() => {
    if (cargando) controlIndicador.current?.iniciar();
    else controlIndicador.current?.terminar();
  }, [cargando]);

  useEffect(() => {
    if (initialPieceId) setSelectedId(initialPieceId);
  }, [initialPieceId]);

  useEffect(() => {
    setCargando(true);
    void snapshotLatest.current(async (isCurrent) => {
      const result = await intentar(loadContentSnapshotAction(workspaceId, { limit: 200 }));
      if (!isCurrent()) return;
      if (result.ok) {
        setSnapshot(result.data);
        setError(null);
        setSelectedId((prev) => {
          if (prev && result.data.pieces.some((p) => p.id === prev)) return prev;
          return result.data.pieces[0]?.id ?? null;
        });
      } else {
        setError(result.message);
      }
    }, () => setCargando(false));
  }, [workspaceId, reintento]);

  useEffect(() => {
    if (!selectedId) {
      setDetalle(null);
      setConflictoVersion(false);
      return;
    }
    setConflictoVersion(false);
    void detalleLatest.current(async (isCurrent) => {
      const result = await intentar(loadContentPieceDetailAction(workspaceId, selectedId));
      if (!isCurrent()) return;
      if (result.ok) {
        setDetalle(result.data);
        setSnapshot((prev) => (prev
          ? { ...prev, pieces: prev.pieces.map((p) => (p.id === result.data.piece.id ? result.data.piece : p)) }
          : prev));
      }
    }, () => undefined);
  }, [workspaceId, selectedId, detalleTick]);

  useEffect(() => {
    void mediosLatest.current(async (isCurrent) => {
      const filter = {
        ...(mediosFiltroMarca ? { brandId: mediosFiltroMarca } : {}),
        usage: mediosFiltroUso,
        includeArchived: mediosArchivados,
      };
      const result = await intentar(loadBrandMediaLibraryAction(workspaceId, filter));
      if (!isCurrent()) return;
      if (result.ok) {
        setMedios(result.data.assets);
        setUsoMedios(result.data.usage);
        setMediosError(null);
      } else {
        setMediosError(result.message);
      }
    }, () => undefined);
  }, [workspaceId, mediosFiltroMarca, mediosFiltroUso, mediosArchivados, mediosTick]);

  const seleccionarPieza = useCallback((pieceId: string) => {
    setSelectedId(pieceId);
    setConflictoVersion(false);
    writePieceIdInUrl(pieceId);
  }, []);

  const recargarTodo = useCallback(() => {
    setReintento((n) => n + 1);
    setDetalleTick((n) => n + 1);
    setMediosTick((n) => n + 1);
    onContenidoCambio?.();
  }, [onContenidoCambio]);

  const brandsById = useMemo(
    () => new Map<string, Brand>((snapshot?.brands ?? []).map((b) => [b.id, b])),
    [snapshot],
  );
  const nombres = useMemo(
    () => buildMemberNames(snapshot?.members ?? [], currentUserId),
    [snapshot, currentUserId],
  );
  const role = snapshot?.members.find((m) => m.userId === currentUserId)?.role ?? null;
  const actor = useMemo(() => ({ userId: currentUserId, role }), [currentUserId, role]);
  const puedeEscribir = canRoleWrite(role);

  const marcasOpciones = useMemo(() => (snapshot?.brands ?? []).map((b) => ({
    id: b.id,
    nombre: b.name,
    color: b.color,
    compartida: b.visibility === "workspace",
    archivada: Boolean(b.archivedAt),
  })), [snapshot]);

  const personasOpciones = useMemo(
    () => (snapshot?.members ?? []).map((m) => ({ id: m.userId, nombre: nombres.get(m.userId) ?? "" })),
    [snapshot, nombres],
  );

  const toMedioItem = useCallback((asset: BrandMediaAssetWithUrls): ContenidoMedioItem => {
    const brand = asset.brandId ? brandsById.get(asset.brandId) : undefined;
    const isAuthor = asset.createdBy === currentUserId;
    const puedeEditar = puedeEscribir && (asset.visibility === "workspace" || isAuthor);
    const puedeEliminar = canDeleteBrandMediaAsset({
      role,
      isAuthor,
      visibility: asset.visibility,
      linkedWorkspaceStatuses: [],
      linkedOwnPrivateStatuses: [],
      wouldEmptyProtectedPiece: false,
    }).allowed;
    return {
      id: asset.id,
      brandId: asset.brandId,
      brandNombre: brand?.name ?? null,
      brandColor: brand?.color ?? null,
      fileName: asset.fileName,
      mimeType: asset.mimeType,
      byteSize: asset.byteSize,
      width: asset.width,
      height: asset.height,
      tags: asset.tags,
      visibility: asset.visibility,
      archived: asset.archivedAt !== null,
      usageCount: asset.usageCount,
      url: asset.url,
      downloadUrl: asset.downloadUrl,
      esMio: isAuthor,
      puedeEditar,
      puedeEliminar,
      createdAt: asset.createdAt,
    };
  }, [brandsById, currentUserId, puedeEscribir, role]);

  const piezasItems = useMemo<ContenidoPiezaItem[] | null>(() => {
    if (!snapshot) return null;
    return snapshot.pieces.map((piece) => {
      const brand = piece.brandId ? brandsById.get(piece.brandId) : undefined;
      const perms = contentPiecePermissions(piece, actor);
      return {
        id: piece.id,
        titulo: piece.title,
        body: piece.body ?? "",
        brief: piece.brief,
        marcaId: piece.brandId,
        marcaNombre: brand?.name ?? null,
        marcaColor: brand?.color ?? null,
        canal: piece.channel,
        estado: piece.status,
        fecha: piece.plannedDate,
        hora: piece.plannedTime,
        campana: piece.campaign,
        responsableId: piece.assigneeId,
        responsableNombre: piece.assigneeId ? (nombres.get(piece.assigneeId) ?? null) : null,
        visibilidad: piece.visibility,
        version: piece.version ?? 1,
        puedeEditar: perms.canEdit,
        puedeEliminar: perms.canDelete,
        puedeCambiarVisibilidad: perms.canChangeVisibility,
      };
    });
  }, [snapshot, brandsById, actor, nombres]);

  const piezaActivaRaw = useMemo(
    () => (detalle?.piece.id === selectedId ? detalle.piece : snapshot?.pieces.find((p) => p.id === selectedId) ?? null),
    [detalle, snapshot, selectedId],
  );

  const detalleMedios = useMemo<ContenidoMedioItem[] | null>(() => {
    if (!selectedId) return null;
    if (!detalle || detalle.piece.id !== selectedId) return null;
    return detalle.media.map((link) => toMedioItem(link.asset));
  }, [detalle, selectedId, toMedioItem]);

  const detalleComentarios = useMemo<ContenidoComentarioItem[] | null>(() => {
    if (!selectedId) return null;
    if (!detalle || detalle.piece.id !== selectedId) return null;
    return detalle.comments.map((comment) => ({
      id: comment.id,
      authorId: comment.authorId,
      authorNombre: nombres.get(comment.authorId) ?? "Persona del equipo",
      body: comment.body,
      createdAt: comment.createdAt,
      puedeEliminar: canDeleteContentComment(
        role,
        comment.authorId === currentUserId,
        detalle.piece.visibility,
        detalle.piece.createdBy === currentUserId,
      ),
    }));
  }, [detalle, selectedId, nombres, role, currentUserId]);

  const detalleHistorial = useMemo(() => {
    if (!selectedId || !detalle || detalle.piece.id !== selectedId) return null;
    return detalle.events.map((ev) => describirEvento(ev, nombres));
  }, [detalle, selectedId, nombres]);

  const mediosItems = useMemo(() => (medios ? medios.map(toMedioItem) : null), [medios, toMedioItem]);

  const siguientesEstados = useMemo<readonly CalendarioEstadoPieza[]>(() => {
    if (!piezaActivaRaw) return [];
    const perms = contentPiecePermissions(piezaActivaRaw, actor);
    return perms.canEdit ? getNextContentStatuses(piezaActivaRaw.status) : [];
  }, [piezaActivaRaw, actor]);

  const exportar = useMemo(() => ({
    json: buildContentExportUrl({ workspaceId, format: "json" }),
    md: buildContentExportUrl({ workspaceId, format: "md" }),
    ics: buildContentExportUrl({ workspaceId, format: "ics" }),
  }), [workspaceId]);

  const handleCrearPieza = async (valores: PiezaFormValores) => {
    setCreandoGuardando(true);
    setCreandoError(null);
    const result = await intentar(createContentPieceAction(workspaceId, crearPiezaInput(valores)));
    setCreandoGuardando(false);
    if (!result.ok) {
      setCreandoError(result.message);
      return;
    }
    setCreandoOpen(false);
    setSnapshot((prev) => (prev ? { ...prev, pieces: [result.data, ...prev.pieces] } : prev));
    seleccionarPieza(result.data.id);
    setDetalleTick((n) => n + 1);
    onContenidoCambio?.();
  };

  const handleGuardarPieza = async (pieceId: string, payload: ContenidoEdicionPayload): Promise<string | null> => {
    const actual = snapshot?.pieces.find((p) => p.id === pieceId) ?? detalle?.piece;
    if (!actual) return "No se encontró la pieza.";
    const updatePayload: Parameters<typeof updateContentPieceAction>[1] = {
      pieceId,
      expectedVersion: actual.version ?? 1,
    };
    if (payload.title !== actual.title) updatePayload.title = payload.title;
    if (payload.body !== (actual.body ?? "")) updatePayload.body = payload.body;
    if (payload.brief !== actual.brief) updatePayload.brief = payload.brief;
    if (payload.campaign !== actual.campaign) updatePayload.campaign = payload.campaign;
    if (payload.channel !== actual.channel) updatePayload.channel = payload.channel;
    if (payload.brandId !== actual.brandId) updatePayload.brandId = payload.brandId;
    if (payload.assigneeId !== actual.assigneeId) updatePayload.assigneeId = payload.assigneeId;
    if (payload.visibility !== actual.visibility) updatePayload.visibility = payload.visibility;

    let latest = actual;
    if (Object.keys(updatePayload).length > 2) {
      const result = await intentar(updateContentPieceAction(workspaceId, updatePayload));
      if (!result.ok) {
        if (result.code === "CONFLICT") setConflictoVersion(true);
        return result.message;
      }
      latest = result.data;
    }

    const currentHora = actual.plannedTime?.slice(0, 5) ?? null;
    if (payload.plannedDate !== actual.plannedDate || payload.plannedTime !== currentHora) {
      const resched = await intentar(rescheduleContentPieceAction(workspaceId, {
        pieceId,
        plannedDate: payload.plannedDate,
        plannedTime: payload.plannedTime,
      }));
      if (!resched.ok) {
        setSnapshot((prev) => (prev ? { ...prev, pieces: prev.pieces.map((p) => (p.id === latest.id ? latest : p)) } : prev));
        return resched.message;
      }
      latest = resched.data;
    }

    setConflictoVersion(false);
    setSnapshot((prev) => (prev ? { ...prev, pieces: prev.pieces.map((p) => (p.id === latest.id ? latest : p)) } : prev));
    setDetalle((prev) => (prev && prev.piece.id === latest.id ? { ...prev, piece: latest } : prev));
    setDetalleTick((n) => n + 1);
    onContenidoCambio?.();
    return null;
  };

  const handleCambiarEstado = async (pieceId: string, estado: CalendarioEstadoPieza): Promise<string | null> => {
    const actual = snapshot?.pieces.find((p) => p.id === pieceId) ?? detalle?.piece;
    if (!actual) return "No se encontró la pieza.";
    const status = getNextContentStatuses(actual.status).find((siguiente) => siguiente === estado);
    if (!status) return "Transición de estado de pieza no permitida.";
    const result = await intentar(transitionContentPieceStatusAction(workspaceId, { pieceId, status }));
    if (!result.ok) return result.message;
    setSnapshot((prev) => (prev ? { ...prev, pieces: prev.pieces.map((p) => (p.id === pieceId ? result.data : p)) } : prev));
    setDetalle((prev) => (prev && prev.piece.id === pieceId ? { ...prev, piece: result.data } : prev));
    setDetalleTick((n) => n + 1);
    onContenidoCambio?.();
    return null;
  };

  const handleEliminarPieza = async (pieceId: string): Promise<string | null> => {
    const result = await intentar(deleteContentPieceAction(workspaceId, { pieceId }));
    if (!result.ok) return result.message;
    const remaining = (snapshot?.pieces ?? []).filter((p) => p.id !== pieceId);
    setSnapshot((prev) => (prev ? { ...prev, pieces: remaining } : prev));
    const nextId = remaining[0]?.id ?? null;
    setSelectedId(nextId);
    writePieceIdInUrl(nextId);
    setMediosTick((n) => n + 1);
    onContenidoCambio?.();
    return null;
  };

  const handleAdjuntarMedio = async (pieceId: string, assetId: string): Promise<string | null> => {
    const result = await intentar(attachPieceMediaAction(workspaceId, { pieceId, assetId }));
    if (!result.ok) return result.message;
    setDetalleTick((n) => n + 1);
    setMediosTick((n) => n + 1);
    return null;
  };

  const handleDesadjuntarMedio = async (pieceId: string, assetId: string): Promise<string | null> => {
    const result = await intentar(detachPieceMediaAction(workspaceId, { pieceId, assetId }));
    if (!result.ok) return result.message;
    setDetalleTick((n) => n + 1);
    setMediosTick((n) => n + 1);
    return null;
  };

  const handleCrearComentario = async (pieceId: string, body: string): Promise<string | null> => {
    const result = await intentar(createContentCommentAction(workspaceId, { pieceId, body }));
    if (!result.ok) return result.message;
    setDetalle((prev) => (prev && prev.piece.id === pieceId ? { ...prev, comments: [...prev.comments, result.data] } : prev));
    return null;
  };

  const handleEliminarComentario = async (pieceId: string, commentId: string): Promise<string | null> => {
    const result = await intentar(deleteContentCommentAction(workspaceId, { pieceId, commentId }));
    if (!result.ok) return result.message;
    setDetalle((prev) => (prev && prev.piece.id === pieceId
      ? { ...prev, comments: prev.comments.filter((c) => c.id !== commentId) }
      : prev));
    return null;
  };

  const handleSubirMedio = async (input: ContenidoSubidaMedioInput): Promise<string | null> => {
    const result = await uploadBrandMediaFile({ workspaceId, ...input });
    if (!result.ok) return result.message;
    setMediosTick((n) => n + 1);
    return null;
  };

  const handleArchivarMedio = async (assetId: string, archived: boolean): Promise<string | null> => {
    const result = await intentar(updateBrandMediaAssetAction(workspaceId, { assetId, archived }));
    if (!result.ok) return result.message;
    setMediosTick((n) => n + 1);
    return null;
  };

  const handleVisibilidadMedio = async (assetId: string, visibility: "private" | "workspace"): Promise<string | null> => {
    const result = await intentar(updateBrandMediaAssetAction(workspaceId, { assetId, visibility }));
    if (!result.ok) return result.message;
    setMediosTick((n) => n + 1);
    setDetalleTick((n) => n + 1);
    return null;
  };

  const handleEliminarMedio = async (assetId: string): Promise<string | null> => {
    const result = await intentar(deleteBrandMediaAssetAction(workspaceId, { assetId }));
    if (!result.ok) return result.message;
    setMediosTick((n) => n + 1);
    setDetalleTick((n) => n + 1);
    return null;
  };

  const valoresNueva = useMemo(() => valoresNuevaPieza(todayDate, currentUserId), [todayDate, currentUserId]);

  return (
    <>
      <ContenidoPanel
        todayDate={todayDate}
        piezas={piezasItems}
        marcas={marcasOpciones}
        personas={personasOpciones}
        usuarioId={currentUserId}
        puedeCrear={puedeEscribir}
        puedeSubirMedios={puedeEscribir}
        puedeCompartir={workspaceKind === "agency"}
        cargando={indicador}
        error={error}
        exportar={exportar}
        onReintentar={() => setReintento((n) => n + 1)}
        onNuevaPieza={() => { setCreandoError(null); setCreandoOpen(true); }}
        piezaSeleccionadaId={selectedId}
        onSeleccionarPieza={seleccionarPieza}
        detalleMedios={detalleMedios}
        detalleComentarios={detalleComentarios}
        detalleHistorial={detalleHistorial}
        siguientesEstados={siguientesEstados}
        conflictoVersion={conflictoVersion}
        onRecargarPieza={recargarTodo}
        onGuardarPieza={handleGuardarPieza}
        onCambiarEstado={handleCambiarEstado}
        onEliminarPieza={handleEliminarPieza}
        onAdjuntarMedio={handleAdjuntarMedio}
        onDesadjuntarMedio={handleDesadjuntarMedio}
        onCrearComentario={handleCrearComentario}
        onEliminarComentario={handleEliminarComentario}
        medios={mediosItems}
        usoMedios={usoMedios
          ? {
              usedBytes: usoMedios.usedBytes,
              maxBytes: BRAND_MEDIA_WORKSPACE_MAX_BYTES,
              assetCount: usoMedios.assetCount,
              maxCount: BRAND_MEDIA_WORKSPACE_MAX_COUNT,
            }
          : null}
        mediosError={mediosError}
        mediosFiltroMarcaId={mediosFiltroMarca}
        mediosFiltroUso={mediosFiltroUso}
        mediosMostrarArchivados={mediosArchivados}
        onMediosFiltroMarca={setMediosFiltroMarca}
        onMediosFiltroUso={setMediosFiltroUso}
        onMediosToggleArchivados={setMediosArchivados}
        onMediosReintentar={() => setMediosTick((n) => n + 1)}
        onSubirMedio={handleSubirMedio}
        onArchivarMedio={handleArchivarMedio}
        onVisibilidadMedio={handleVisibilidadMedio}
        onEliminarMedio={handleEliminarMedio}
      />

      <PiezaFormDialog
        isOpen={creandoOpen}
        modo="crear"
        valoresIniciales={valoresNueva}
        marcas={marcasOpciones}
        personas={personasOpciones}
        usuarioId={currentUserId}
        puedeCompartir={workspaceKind === "agency"}
        puedeCambiarVisibilidad
        guardando={creandoGuardando}
        error={creandoError}
        onGuardar={(valores) => void handleCrearPieza(valores)}
        onCerrar={() => { setCreandoOpen(false); setCreandoError(null); }}
      />
    </>
  );
}
