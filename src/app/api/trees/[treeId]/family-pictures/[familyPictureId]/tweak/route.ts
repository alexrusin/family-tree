import { logError } from "@/lib/logger";
import { withTreeRole } from "@/lib/with-tree-role";
import { FAMILY_PICTURE_FREE_TEXT_MAX_LENGTH } from "@/lib/family-picture/preset-catalog";
import { checkFamilyPictureContent } from "@/lib/family-picture/content-guard";
import type { FamilyPictureMemberSnapshot } from "../../route";
import { isOrientation } from "@/lib/family-picture/preset-catalog";
import { processFamilyPictureTweak } from "@/lib/family-picture/run-generation";
import {
  refundGenerationAllowance,
  reserveGenerationAllowance,
} from "@/lib/family-picture/allowance-ledger";
import { getGlobalBudgetStatus } from "@/lib/family-picture/global-budget";
import { randomUUID } from "crypto";

export const POST = withTreeRole<{ treeId: string; familyPictureId: string }>(
  "viewer",
  async (ctx) => {
    const { familyPictureId } = ctx.params;

    // Same operator-side global kill-switch as initial generation, checked
    // first and ahead of any per-user work or paid call.
    const budgetStatus = await getGlobalBudgetStatus(ctx.prisma);
    if (budgetStatus === "closed") {
      return Response.json({ errorCode: "ERR_FEATURE_PAUSED" }, { status: 503 });
    }

    const body = await ctx.request.json().catch(() => null);
    const instructionRaw = body?.instruction;
    if (typeof instructionRaw !== "string" || instructionRaw.trim().length === 0) {
      return Response.json({ errorCode: "ERR_INSTRUCTION_REQUIRED" }, { status: 400 });
    }
    const instruction = instructionRaw.trim();
    if (instruction.length > FAMILY_PICTURE_FREE_TEXT_MAX_LENGTH) {
      return Response.json({ errorCode: "ERR_TEXT_TOO_LONG" }, { status: 400 });
    }
    // ADR 0008: the tweak instruction is a free-text surface reaching the
    // model, so it passes the same content guard as the other free-text fields.
    if (!checkFamilyPictureContent(instruction).ok) {
      return Response.json({ errorCode: "ERR_TEXT_NOT_ALLOWED" }, { status: 400 });
    }

    const picture = await ctx.prisma.familyPicture.findFirst({
      where: { id: familyPictureId, treeId: ctx.params.treeId },
      select: {
        userId: true,
        currentVersionNumber: true,
        memberSnapshot: true,
        orientation: true,
      },
    });

    if (!picture || picture.userId !== ctx.user.id) {
      return Response.json({ errorCode: "ERR_NOT_FOUND" }, { status: 404 });
    }

    if (picture.currentVersionNumber === null) {
      return Response.json({ errorCode: "ERR_NO_VERSION_TO_TWEAK" }, { status: 400 });
    }

    // Tweak from whichever Version is currently shown — which may be an
    // earlier one the user reverted to, not necessarily the latest.
    const baseVersion = await ctx.prisma.familyPictureVersion.findUnique({
      where: {
        familyPictureId_versionNumber: {
          familyPictureId,
          versionNumber: picture.currentVersionNumber,
        },
      },
      select: { s3Key: true },
    });
    if (!baseVersion) {
      return Response.json({ errorCode: "ERR_NO_VERSION_TO_TWEAK" }, { status: 400 });
    }

    // Re-supply the depicted Members' current face crops as likeness references
    // (PRD story 17). Looked up live by the snapshot's member ids: the base
    // Version anchors the composition, so any Member since deleted or without a
    // Profile Photo simply contributes no crop.
    const snapshot =
      (picture.memberSnapshot as unknown as FamilyPictureMemberSnapshot[]) ?? [];
    const membersWithPhotos = await ctx.prisma.treeMember.findMany({
      where: { id: { in: snapshot.map((m) => m.id) }, treeId: ctx.params.treeId },
      select: { photoKey: true },
    });
    const referencePhotoKeys = membersWithPhotos
      .map((m) => m.photoKey)
      .filter((key): key is string => key !== null);

    // Reserve the allowance slot before any paid work and before creating the
    // Generation row itself, so a user at their cap is hard-blocked
    // synchronously with no Generation ever created — same rule as initial
    // generation (issue 08).
    const reservationId = randomUUID();
    const reservation = await reserveGenerationAllowance(
      ctx.prisma,
      ctx.user.id,
      reservationId,
    );
    if (!reservation.ok) {
      return Response.json(
        { errorCode: "ERR_ALLOWANCE_EXHAUSTED", resetAt: reservation.resetAt.toISOString() },
        { status: 403 },
      );
    }

    let generation: { id: string };
    try {
      generation = await ctx.prisma.generation.create({
        data: {
          id: reservationId,
          userId: ctx.user.id,
          familyPictureId,
          status: "pending",
        },
      });
    } catch (error) {
      await refundGenerationAllowance(ctx.prisma, reservationId);
      throw error;
    }

    processFamilyPictureTweak({
      generationId: generation.id,
      familyPictureId,
      userId: ctx.user.id,
      baseImageKey: baseVersion.s3Key,
      referencePhotoKeys,
      instruction,
      // Orientation is locked at creation (CONTEXT.md "Family Picture
      // Orientation") — sourced from the stored Family Picture, never the
      // tweak request.
      orientation: isOrientation(picture.orientation) ? picture.orientation : "landscape",
    }).catch((error) => {
      logError("picture.crashed", {
        generationId: generation.id,
        kind: "tweak",
        error,
      });
    });

    return Response.json(
      { familyPictureId, generationId: generation.id },
      { status: 202 },
    );
  },
);
