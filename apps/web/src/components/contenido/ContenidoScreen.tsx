"use client";

import {
  APPROVAL_LINK_LABEL_MAX,
  APPROVAL_LINK_MAX_PIECES,
  APPROVAL_LINK_TTL_DEFAULT_DAYS,
  APPROVAL_LINK_TTL_MAX_DAYS,
  BRAND_MEDIA_WORKSPACE_MAX_BYTES,
  BRAND_MEDIA_WORKSPACE_MAX_COUNT,
  canDeleteBrandMediaAsset,
  canIssueApprovalLink,
  canDeleteContentComment,
  canRoleWrite,
  contentPiecePermissions,
  getNextContentStatuses,
  type Brand,
  type ApprovalDecisionRecord,
  type ApprovalLinkSummary,
  type BrandMediaWorkspaceUsage,
  type ContentPiece,
  type ContentPieceComment,
  type ContentPieceEvent,
  type ContentPieceMediaLink,
  type ContentWorkspaceSnapshot,
} from "@hubly/application";
import {
  AprobacionPiezaSeccion,
  ContenidoPanel,
  EnviarAprobacionDialog,
  PiezaFormDialog,
  ROLE_LABEL,
  type CalendarioEstadoPieza,
  type ContenidoComentarioItem,
  type ContenidoEdicionPayload,
  type ContenidoMedioItem,
  type ContenidoPiezaItem,
  type ContenidoSubidaMedioInput,
  type ContenidoUsoFiltro,
  type EnlaceAprobacionEmitido,
  type EnviarAprobacionValores,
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
import {
  issueApprovalLinkAction,
  listApprovalLinksAction,
  listPieceApprovalDecisionsAction,
  revokeApprovalLinkAction,
  withdrawPieceFromApprovalAction,
} from "../../actions/approval";
import { buildContentExportUrl } from "../../lib/content-export";
import type { BrandMediaAssetWithUrls } from "../../server/composition/brand-media";
import { crearPiezaInput, describirEvento, valoresNuevaPieza } from "../calendario/pieza-edicion";
import { createIndicadorCarga } from "../indicador-carga";
import { createLatestWins } from "../latest-wins";
import { decisionesDePieza, enlacesDePieza, piezasParaEnviar } from "./aprobacion-equipo";
import { uploadBrandMediaFile } from "./brand-media-upload";

export interface ContenidoScreenProps {
  workspaceId: string;
  todayDate: string;
  currentUserId: string;
  workspaceKind: "personal" | "agency";
  initialPieceId?: string | null | undefined;
  /** Secuencia que permite re-seleccionar la misma pieza desde `Ctrl+K` o Hoy aunque el usuario hubiera abierto otra. */
  initialPieceSeq?: number | undefined;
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

type ResultadoAprobacion<T> = { ok: true; data: T } | { ok: false; code: string; message: string };
const intentarAprobacion = <T,>(accion: Promise<ResultadoAprobacion<T>>): Promise<ResultadoAprobacion<T>> =>
  accion.catch(() => ({ ok: false, code: "INTERNAL", message: FALLO_RED }));

interface AprobacionPiezaEstado {
  pieceId: string;
  links: ApprovalLinkSummary[];
  decisiones: ApprovalDecisionRecord[];
  cargadoEl: Date;
}

interface EnvioAprobacionEstado {
  abierto: boolean;
  enviando: boolean;
  error: string | null;
  /** URL con el token: solo vive en memoria mientras el diálogo está abierto. */
  enlace: EnlaceAprobacionEmitido | null;
}

const ENVIO_CERRADO: EnvioAprobacionEstado = { abierto: false, enviando: false, error: null, enlace: null };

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
  workspaceId, todayDate, currentUserId, workspaceKind, initialPieceId, initialPieceSeq, onContenidoCambio,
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

  const [aprobacion, setAprobacion] = useState<AprobacionPiezaEstado | null>(null);
  const [aprobacionError, setAprobacionError] = useState<string | null>(null);
  const [aprobacionDisponible, setAprobacionDisponible] = useState(true);
  const [envio, setEnvio] = useState<EnvioAprobacionEstado>(ENVIO_CERRADO);
  const aprobacionLatest = useRef(createLatestWins());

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
  }, [initialPieceId, initialPieceSeq]);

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

  useEffect(() => {
    if (!selectedId || !aprobacionDisponible) {
      setAprobacion(null);
      return;
    }
    void aprobacionLatest.current(async (isCurrent) => {
      const [links, decisiones] = await Promise.all([
        intentarAprobacion(listApprovalLinksAction(workspaceId, { pieceId: selectedId })),
        intentarAprobacion(listPieceApprovalDecisionsAction(workspaceId, selectedId)),
      ]);
      if (!isCurrent()) return;
      // Piloto apagado en este espacio: la sección desaparece en lugar de mostrar un error permanente.
      if ((!links.ok && links.code === "NOT_FOUND") || (!decisiones.ok && decisiones.code === "NOT_FOUND")) {
        setAprobacionDisponible(false);
        return;
      }
      if (links.ok && decisiones.ok) {
        setAprobacion({ pieceId: selectedId, links: links.data, decisiones: decisiones.data, cargadoEl: new Date() });
        setAprobacionError(null);
      } else {
        setAprobacionError(!links.ok ? links.message : !decisiones.ok ? decisiones.message : null);
      }
    }, () => undefined);
  }, [workspaceId, selectedId, detalleTick, aprobacionDisponible]);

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

  const puedeGestionarAprobacion = canIssueApprovalLink(role);
  const aprobacionActual = aprobacion && aprobacion.pieceId === selectedId ? aprobacion : null;

  const piezasEnvio = useMemo(() => {
    if (!snapshot || !piezaActivaRaw) return [];
    const mediaCountById = new Map<string, number>();
    if (detalle && detalle.piece.id === piezaActivaRaw.id) mediaCountById.set(detalle.piece.id, detalle.media.length);
    const marca = piezaActivaRaw.brandId ? brandsById.get(piezaActivaRaw.brandId)?.name ?? null : null;
    return piezasParaEnviar(snapshot.pieces, {
      workspaceKind,
      currentUserId,
      brandId: piezaActivaRaw.brandId,
      mediaCountById,
    }).map((p) => ({ ...p, marcaNombre: marca }));
  }, [snapshot, piezaActivaRaw, detalle, brandsById, workspaceKind, currentUserId]);

  const handleEnviarAprobacion = async (valores: EnviarAprobacionValores) => {
    setEnvio((prev) => ({ ...prev, enviando: true, error: null }));
    const result = await intentarAprobacion(issueApprovalLinkAction(workspaceId, {
      pieceIds: valores.pieceIds,
      ttlDays: valores.dias,
      ...(valores.etiqueta ? { label: valores.etiqueta } : {}),
      ...(valores.correoCliente ? { recipientEmail: valores.correoCliente } : {}),
    }));
    if (!result.ok) {
      setEnvio((prev) => ({ ...prev, enviando: false, error: result.message }));
      return;
    }
    const { emailDelivery } = result.data;
    const correoEnvio = emailDelivery.status === "sent"
      ? { estado: "enviado" as const, correo: emailDelivery.recipientEmail }
      : emailDelivery.status === "rate_limited"
        ? { estado: "limitado" as const, correo: emailDelivery.recipientEmail }
        : emailDelivery.status === "failed"
          ? { estado: "fallo" as const, correo: emailDelivery.recipientEmail }
          : null;
    setEnvio({
      abierto: true,
      enviando: false,
      error: null,
      enlace: {
        url: result.data.approvalUrl,
        caducaEl: result.data.link.expiresAt,
        totalPiezas: result.data.link.pieces.length,
        correoEnvio,
      },
    });
    recargarTodo();
  };

  const handleRevocarEnlace = async (linkId: string): Promise<string | null> => {
    const result = await intentarAprobacion(revokeApprovalLinkAction(workspaceId, { linkId }));
    if (!result.ok) return result.message;
    recargarTodo();
    return null;
  };

  const handleRetirarDeAprobacion = async (): Promise<string | null> => {
    if (!selectedId) return "No se encontró la pieza.";
    const result = await intentarAprobacion(withdrawPieceFromApprovalAction(workspaceId, { pieceId: selectedId }));
    if (!result.ok) return result.message;
    recargarTodo();
    return null;
  };

  const seccionAprobacion = aprobacionDisponible && piezaActivaRaw ? (
    <AprobacionPiezaSeccion
      enlaces={aprobacionActual ? enlacesDePieza(aprobacionActual.links, piezaActivaRaw.id, aprobacionActual.cargadoEl) : null}
      decisiones={aprobacionActual ? decisionesDePieza(aprobacionActual.decisiones) : null}
      enAprobacion={piezaActivaRaw.status === "aprobacion_cliente"}
      puedeGestionar={puedeGestionarAprobacion}
      puedeEnviar={puedeGestionarAprobacion && piezaActivaRaw.status === "revision"}
      error={aprobacionError}
      onEnviar={() => setEnvio({ ...ENVIO_CERRADO, abierto: true })}
      onRevocar={handleRevocarEnlace}
      onRetirar={handleRetirarDeAprobacion}
    />
  ) : undefined;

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
        seccionDetalle={seccionAprobacion}
      />

      <EnviarAprobacionDialog
        isOpen={envio.abierto}
        piezas={piezasEnvio}
        preseleccionIds={selectedId ? [selectedId] : []}
        maxPiezas={APPROVAL_LINK_MAX_PIECES}
        diasPorDefecto={APPROVAL_LINK_TTL_DEFAULT_DAYS}
        diasMax={APPROVAL_LINK_TTL_MAX_DAYS}
        etiquetaMax={APPROVAL_LINK_LABEL_MAX}
        enviando={envio.enviando}
        error={envio.error}
        enlace={envio.enlace}
        onEnviar={(valores) => void handleEnviarAprobacion(valores)}
        onCerrar={() => setEnvio(ENVIO_CERRADO)}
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
