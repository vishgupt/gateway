import { z } from 'zod';

const nameSchema = z.string().trim().min(1);

export const organizationCreateSchema = z.object({
  name: nameSchema,
  initialWorkspaceName: nameSchema.optional(),
});

export const organizationUpdateSchema = z.object({
  name: nameSchema,
});

export const workspaceCreateSchema = z.object({
  orgId: z.string().uuid(),
  name: nameSchema,
});

export const workspaceUpdateSchema = z.object({
  name: nameSchema,
});

export const switchWorkspaceSchema = z.object({
  workspaceId: z.string().uuid(),
});
