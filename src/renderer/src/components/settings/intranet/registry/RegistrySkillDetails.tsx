import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '../../../ui/dialog'
import type { useIntranetSkillRegistry } from './use-intranet-skill-registry'

export function RegistrySkillDetails({
  registry
}: {
  registry: ReturnType<typeof useIntranetSkillRegistry>
}): React.JSX.Element {
  const t = useTranslate()
  const { details, preparation, busy, result, error } = registry
  const conflict =
    preparation &&
    ['modified', 'unowned', 'external-link', 'name-collision'].includes(preparation.currentState)
  return (
    <Dialog
      open={Boolean(details)}
      onOpenChange={(open) => {
        if (!open) {
          registry.close()
        }
      }}
    >
      <DialogContent surface="security" scrollable>
        <DialogHeader>
          <DialogTitle>{details?.skill.name}</DialogTitle>
          <DialogDescription>{details?.skill.description}</DialogDescription>
        </DialogHeader>
        <p className="text-sm">
          {t(
            'intranet.registry.installTarget',
            'Install for the detected agents on this PC. Existing local changes are checked before replacement.'
          )}
        </p>
        <details>
          <summary className="cursor-pointer text-sm">
            {t('intranet.registry.instructions', 'Instructions and files')}
          </summary>
          <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md border p-3 text-xs scrollbar-sleek">
            {details?.content}
          </pre>
          <ul className="mt-2 max-h-32 overflow-auto text-xs font-mono scrollbar-sleek">
            {details?.files.map((file) => (
              <li key={file}>{file}</li>
            ))}
          </ul>
        </details>
        {preparation ? (
          <div data-registry-prepared="" className="space-y-2 rounded-md border p-3 text-sm">
            <p>
              {t('intranet.registry.prepared', '{{count}} files · {{bytes}} bytes', {
                count: preparation.fileCount,
                bytes: preparation.totalBytes
              })}
            </p>
            <p className="text-muted-foreground">
              {t('intranet.registry.agents', 'Agents: {{agents}}', {
                agents: preparation.providers.join(', ') || '—'
              })}
            </p>
            <p className="break-all font-mono text-xs">
              {t('intranet.registry.digest', 'SHA-256: {{digest}}', { digest: preparation.digest })}
            </p>
            {preparation.scripts.length ? (
              <p>
                {t('intranet.registry.scripts', 'Includes scripts: {{files}}', {
                  files: preparation.scripts.join(', ')
                })}
              </p>
            ) : null}
            {conflict ? (
              <p role="status">
                {t(
                  'intranet.registry.conflict',
                  'Local changes, an unmanaged folder, or a name conflict were found. Review the existing skill before replacing it.'
                )}
              </p>
            ) : null}
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {result ? (
          <p role="status" className="text-sm">
            {t(`intranet.registry.outcome.${result.status}`, result.status)}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => registry.close()}>
            {t('intranet.registry.close', 'Close')}
          </Button>
          {busy === 'prepare' || busy === 'install' ? (
            <Button type="button" variant="ghost" onClick={() => void registry.cancel()}>
              {t('intranet.registry.cancel', 'Cancel')}
            </Button>
          ) : null}
          {preparation ? (
            <Button
              type="button"
              variant={conflict ? 'destructive' : 'default'}
              disabled={
                Boolean(busy) ||
                ['external-link', 'name-collision'].includes(preparation.currentState)
              }
              onClick={() =>
                void registry.install(conflict ? 'replace-and-discard-local' : 'replace-unmodified')
              }
            >
              {busy === 'install'
                ? t('intranet.registry.installing', 'Installing…')
                : conflict
                  ? t('intranet.registry.replace', 'Discard local changes and replace')
                  : t('intranet.registry.install', 'Install skill')}
            </Button>
          ) : !result ? (
            <Button
              type="button"
              data-registry-prepare=""
              disabled={Boolean(busy)}
              onClick={() => void registry.prepare()}
            >
              {busy === 'prepare'
                ? t('intranet.registry.preparing', 'Preparing files…')
                : t('intranet.registry.prepare', 'Prepare installation')}
            </Button>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  )
}
