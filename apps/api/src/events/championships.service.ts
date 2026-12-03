import { Prisma, type PrismaClient } from '@mxpro/db';
import { type ChampionshipDto, championshipInputSchema, championshipRulesSchema } from '@mxpro/shared';
import { AppError } from '../errors.ts';

/** Campeonatos: agrupam etapas para o ranking (fase 7). */

const include = { _count: { select: { events: true } } } satisfies Prisma.ChampionshipInclude;
type ChampionshipRow = Prisma.ChampionshipGetPayload<{ include: typeof include }>;

const notFound = () => new AppError(404, 'CHAMPIONSHIP_NOT_FOUND', 'Campeonato não encontrado.');

function toDto(c: ChampionshipRow): ChampionshipDto {
  return {
    id: c.id,
    name: c.name,
    season: c.season,
    eventCount: c._count.events,
    discardCount: c.discardCount,
    tiebreak: c.tiebreak,
  };
}

/** Nome + temporada repetidos viram uma mensagem clara (o banco garante a unicidade). */
async function withDuplicateCheck<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw new AppError(409, 'CHAMPIONSHIP_EXISTS', 'Já existe um campeonato com esse nome nessa temporada.', [
        { field: 'name', message: 'Já existe um campeonato com esse nome nessa temporada.' },
      ]);
    }
    throw err;
  }
}

export async function listChampionships(db: PrismaClient): Promise<ChampionshipDto[]> {
  const rows = await db.championship.findMany({ include, orderBy: [{ season: 'desc' }, { name: 'asc' }] });
  return rows.map(toDto);
}

export async function createChampionship(db: PrismaClient, body: unknown): Promise<ChampionshipDto> {
  const data = championshipInputSchema.parse(body);
  return toDto(await withDuplicateCheck(() => db.championship.create({ data, include })));
}

export async function getChampionship(db: PrismaClient, id: string): Promise<ChampionshipDto> {
  const row = await db.championship.findUnique({ where: { id }, include });
  if (!row) throw notFound();
  return toDto(row);
}

/** Campos aceitos no PATCH: nome, temporada e as regras do ranking. */
const updateSchema = championshipInputSchema.partial().extend(championshipRulesSchema.partial().shape);

/**
 * Atualiza o campeonato. Mudar as regras do ranking (descarte/desempate) grava um `AuditLog`
 * na mesma transação: o ranking é calculado na hora, então a mudança vale na próxima consulta.
 */
export async function updateChampionship(
  db: PrismaClient,
  id: string,
  body: unknown,
  userId?: string,
): Promise<ChampionshipDto> {
  const data = updateSchema.parse(body);
  return withDuplicateCheck(() =>
    db.$transaction(async (tx) => {
      const current = await tx.championship.findUnique({ where: { id } });
      if (!current) throw notFound();
      const row = await tx.championship.update({ where: { id }, data, include });
      const before = { discardCount: current.discardCount, tiebreak: current.tiebreak };
      const after = { discardCount: row.discardCount, tiebreak: row.tiebreak };
      if (before.discardCount !== after.discardCount || before.tiebreak !== after.tiebreak) {
        await tx.auditLog.create({
          data: { entityType: 'championship', entityId: id, action: 'rules.change', before, after, userId },
        });
      }
      return toDto(row);
    }),
  );
}

/** Só campeonato sem etapas pode ser excluído (condição e exclusão num comando só). */
export async function deleteChampionship(db: PrismaClient, id: string): Promise<void> {
  if (!(await db.championship.count({ where: { id } }))) throw notFound();
  const { count } = await db.championship.deleteMany({ where: { id, events: { none: {} } } });
  if (count === 0) {
    throw new AppError(409, 'CHAMPIONSHIP_HAS_EVENTS', 'Este campeonato tem etapas. Exclua ou mova as etapas antes.');
  }
}
