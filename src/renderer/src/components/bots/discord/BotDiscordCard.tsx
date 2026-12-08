import React, { useState } from 'react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import {
  useBotSettingsAccounts,
  useBotSettingsComputers
} from '@/components/settings/bots/bot-settings-computers'
import { useTranslate } from '@/i18n/use-translate'
import { updateBot, useBots } from '@/lib/bot-catalog'
import { botDiscordCalls } from '@/lib/bot-connector-host-calls'
import { refreshBotDiscord, useBotDiscord } from '@/lib/bot-discord-state'
import {
  botDiscordServers,
  botMemberSource,
  type Bot,
  type BotDiscordServer
} from '../../../../../shared/bot-types'
import {
  discordGuildDefaultBot,
  type ConnectorDiscordGuild
} from '../../../../../shared/connector-bot-discord-contract'
import { connectorAddAccessLabel } from '../bot-connectors'
import { BotConnectorRow } from '../BotConnectorRow'
import { BotConnectorSection } from '../bot-connector-people'
import type { BotConnectorTitle } from '../bot-connector-titles'
import { BotHowToAsk } from '../BotHowToAsk'
import { botErrorMessage } from '../bot-presentation'
import { BotWhoCanAskInsetList } from '../BotWhoCanAskInsetList'
import { useConnectorSetup } from '../ConnectorSetupDialogs'
import { useBotHostLabel } from '../use-bot-host-label'
import { botDiscordErrorMessage, discordHowToAsk } from './bot-discord-copy'
import { BotDiscordSetupDialog } from './BotDiscordSetupDialog'
import { DISCORD } from './BotDiscordSetupFlow'
import { discordCardFace, useDiscordWhoCanAsk } from './use-discord-who-can-ask'

const otherRecordUsesGuild = (bot: Bot, accountBots: readonly Bot[], guildId: string): boolean =>
  accountBots.some(
    (o) =>
      !(o.id === bot.id && o.hostId === bot.hostId) &&
      botDiscordServers(o).some((e) => e.guildId === guildId)
  )

export function guildHasRemoteDefault(
  guild: ConnectorDiscordGuild | undefined,
  accountBots: readonly Pick<Bot, 'id'>[]
): boolean {
  const known = guild ? new Set(accountBots.map((e) => e.id)) : null
  return Boolean(
    known &&
    [guild!.defaultBotId, ...Object.values(guild!.defaultBotByUserId ?? {})].some(
      (id) => Boolean(id) && !known.has(id!)
    )
  )
}

export async function removeDiscordServerFromBot(args: {
  bot: Bot
  accountBots: readonly Bot[]
  guildId: string
  otherComputerMayHaveServer?: boolean
  saveBot: (
    bot: Bot,
    u: { discordServers: BotDiscordServer[]; members: Bot['members'] }
  ) => Promise<unknown>
  disconnectGuild: (guildId: string) => Promise<{ ok: true } | { ok: false; error: string }>
  refresh: () => Promise<unknown>
}): Promise<{ disconnected: boolean; error: string | null }> {
  const {
    bot,
    accountBots,
    guildId,
    otherComputerMayHaveServer,
    saveBot,
    disconnectGuild,
    refresh
  } = args
  await saveBot(bot, {
    discordServers: botDiscordServers(bot).filter((e) => e.guildId !== guildId),
    members: bot.members.filter(
      (m) => botMemberSource(m) !== 'discord' || m.workspaceId !== guildId
    )
  })
  if (otherRecordUsesGuild(bot, accountBots, guildId) || otherComputerMayHaveServer) {
    return { disconnected: false, error: null }
  }
  const res = await disconnectGuild(guildId)
  await refresh()
  return !res.ok && res.error !== 'not_connected'
    ? { disconnected: false, error: res.error }
    : { disconnected: true, error: null }
}

export function useDiscordCard(bot: Bot, server: BotDiscordServer) {
  const view = useBotDiscord(bot.hostId)
  const face = discordCardFace(server, view, useBotHostLabel(bot.hostId))
  return {
    view,
    face,
    people: useDiscordWhoCanAsk(bot.hostId, server, face.linked && face.installed)
  }
}

export function BotDiscordCard(p: {
  bot: Bot
  server: BotDiscordServer
  title?: BotConnectorTitle
  defaultOpen?: boolean
}): React.JSX.Element {
  const { bot, server, title, defaultOpen } = p
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const hostName = useBotHostLabel(bot.hostId)
  const computers = useBotSettingsComputers()
  const account = useBotSettingsAccounts(computers).find((e) => e.hostIds.includes(bot.hostId))
  const hostSet = new Set(account ? account.hostIds : [bot.hostId])
  const accountBots = useBots().filter((entry) => hostSet.has(entry.hostId))
  const { view, face, people } = useDiscordCard(bot, server)
  const [setupOpen, setSetupOpen] = useState(false)
  const addAccess = useConnectorSetup(bot)
  const place = server.guildName || server.guildId

  const ready = view.status === 'ready' ? view.discord : null
  const liveGuild = ready?.guilds.find((e) => e.guildId === server.guildId)
  const remoteMayHave =
    computers.some((c) => !c.local && c.state !== 'live') ||
    guildHasRemoteDefault(liveGuild, accountBots)
  const keepConnected = otherRecordUsesGuild(bot, accountBots, server.guildId) || remoteMayHave
  const defaultId = liveGuild ? discordGuildDefaultBot(liveGuild, ready?.accounts[0]?.userId) : null
  const defaultName = defaultId ? accountBots.find((c) => c.id === defaultId)?.name : null
  const description =
    face.installed && defaultName
      ? `${face.description} · ${t('bots.discord.connection.yourDefaultHere', 'Your default here: {{name}}', { name: defaultName })}`
      : face.description

  const remove = async (): Promise<void> => {
    const vars = { server: place, name: bot.name }
    const ok = await confirm({
      title: t('bots.slack.connection.removeFromTitle', 'Remove {{name}} from {{place}}?', {
        name: bot.name,
        place
      }),
      description: keepConnected
        ? t(
            'bots.discord.connection.removeSharedNote',
            'People in {{server}} can no longer ask {{name}}, and its Discord people and roles here are cleared. Your account stays connected in {{server}}; disconnect it in Settings › Discord if no other computer uses it.',
            vars
          )
        : t(
            'bots.discord.connection.removeLastNote',
            'People in {{server}} can no longer ask {{name}}, and its Discord people and roles here are cleared. Orca disconnects {{server}} from your account and stays in Discord if another Orca account still uses it.',
            vars
          ),
      confirmLabel: t('bots.discord.connection.removeConfirm', 'Remove'),
      confirmVariant: 'destructive'
    })
    if (!ok) {
      return
    }
    try {
      const res = await removeDiscordServerFromBot({
        bot,
        accountBots,
        guildId: server.guildId,
        otherComputerMayHaveServer: remoteMayHave,
        saveBot: updateBot,
        disconnectGuild: (guildId) => botDiscordCalls(bot.hostId).disconnect({ guildId }),
        refresh: () => refreshBotDiscord(bot.hostId)
      })
      if (res.error) {
        const error = botDiscordErrorMessage(res.error, hostName)
        toast.error(
          t(
            'bots.discord.connection.disconnectRetryHint',
            '{{error}} You can retry disconnecting {{server}} in Settings › Discord.',
            { error, server: place }
          )
        )
      }
    } catch (error: unknown) {
      toast.error(botErrorMessage(error))
    }
  }

  const fix =
    face.status?.tone === 'attention'
      ? {
          label: t('bots.discord.connection.finishSetup', 'Finish setup'),
          onClick: () => setSetupOpen(true)
        }
      : null
  const add = ready?.allowed
    ? { label: connectorAddAccessLabel('discord'), onClick: () => addAccess.start('discord') }
    : undefined
  const removeAction = {
    label: t('bots.connector.removeFrom', 'Remove from {{place}}…', { place }),
    onSelect: () => void remove()
  }

  return (
    <BotConnectorRow
      connector={DISCORD}
      name={title ?? 'Discord'}
      description={description}
      status={face.status}
      checking={view.status === 'loading'}
      fix={fix}
      bot={bot}
      howToAsk={discordHowToAsk(bot)}
      people={people}
      defaultOpen={defaultOpen}
      add={add}
      remove={removeAction}
      body={
        <>
          <BotConnectorSection title={t('bots.connector.howToAsk', 'How to ask')}>
            <p className="mb-3 text-xs leading-5 text-muted-foreground">
              <BotHowToAsk text={discordHowToAsk(bot)} />
            </p>
          </BotConnectorSection>
          <BotWhoCanAskInsetList bot={bot} service={people} />
        </>
      }
    >
      <BotDiscordSetupDialog
        bot={bot}
        guildId={server.guildId}
        open={setupOpen}
        onOpenChange={setSetupOpen}
      />
      {addAccess.dialogs}
    </BotConnectorRow>
  )
}
