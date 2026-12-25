import { NextResponse } from "next/server";
import { PrismaClient } from "@/generated/prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { auth } from "@/lib/auth";
import { withRequestLog } from "@/lib/request-log";
import { generateShareToken } from "@/lib/tree-utils";
import {
  GedcomImportError,
  importGedcomTree,
} from "@/lib/gedcom/import-service";

function getPrismaClient() {
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
}

export const POST = withRequestLog(async (request, scope) => {
  try {
    const session = await auth.api.getSession({
      headers: request.headers,
    });

    if (!session?.user) {
      return NextResponse.json(
        { errorCode: "ERR_UNAUTHORIZED" },
        { status: 401 },
      );
    }

    scope.userId = session.user.id;

    const formData = await request.formData();
    const file = formData.get("file");

    if (!(file instanceof Blob)) {
      return NextResponse.json({ errorCode: "ERR_NO_FILE" }, { status: 400 });
    }

    const fileBuffer = await file.arrayBuffer();
    const fileName = file instanceof File ? file.name : null;
    const prisma = getPrismaClient();

    const { treeId, report } = await importGedcomTree({
      repo: {
        createTreeWithMembers: ({ ownerId, name, members, relationships }) =>
          prisma.$transaction(async (tx) => {
            const tree = await tx.familyTree.create({
              data: {
                name,
                ownerId,
                shareToken: generateShareToken(),
                shareEnabled: false,
                memberCount: members.length,
              },
            });

            if (members.length > 0) {
              await tx.treeMember.createMany({
                data: members.map((member) => ({
                  id: member.id,
                  treeId: tree.id,
                  firstName: member.firstName,
                  lastName: member.lastName ?? null,
                  gender: member.gender,
                  isLiving: member.isLiving,
                  birthPrecision: member.birthPrecision ?? null,
                  birthYear: member.birthYear ?? null,
                  birthMonth: member.birthMonth ?? null,
                  birthDay: member.birthDay ?? null,
                  deathPrecision: member.deathPrecision ?? null,
                  deathYear: member.deathYear ?? null,
                  deathMonth: member.deathMonth ?? null,
                  deathDay: member.deathDay ?? null,
                  bio: member.bio ?? null,
                })),
              });
            }

            if (relationships.length > 0) {
              await tx.relationship.createMany({
                data: relationships.map((relationship) => ({
                  treeId: tree.id,
                  fromMemberId: relationship.fromMemberId,
                  toMemberId: relationship.toMemberId,
                  type: relationship.type,
                })),
              });
            }

            return { treeId: tree.id };
          }),
      },
      actorUserId: session.user.id,
      fileName,
      fileBuffer,
    });

    return NextResponse.json({ treeId, report }, { status: 201 });
  } catch (error) {
    if (error instanceof GedcomImportError) {
      return NextResponse.json(
        { errorCode: error.code, message: error.message },
        { status: 400 },
      );
    }

    scope.logUnexpectedError(error);
    return NextResponse.json({ errorCode: "ERR_INTERNAL" }, { status: 500 });
  }
});
