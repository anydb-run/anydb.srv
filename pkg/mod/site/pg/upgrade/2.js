// Upgrade app_user from version 1 (no email column) to version 2.
export default async (query, schema) => {
  await query('ALTER TABLE "' + schema + '".app_user ADD COLUMN email varchar(255) UNIQUE')
}
