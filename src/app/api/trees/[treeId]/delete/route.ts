import { logInfo } from "@/lib/logger";
import { withTreeRole } from "@/lib/with-tree-role";

export const DELETE = withTreeRole("owner", async (ctx) => {
  await ctx.prisma.familyTree.delete({
    where: { id: ctx.params.treeId },
  });

  logInfo("tree.deleted", {
    treeId: ctx.params.treeId,
    userId: ctx.user.id,
  });

  return Response.json(
    { success: true, message: "Tree deleted successfully" },
    { status: 200 },
  );
});
