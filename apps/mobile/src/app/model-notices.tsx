// v0.37: the licence notices, credits and citations of the model files setup can download and of
// the word lists the app ships (`MODEL_NOTICES` in `@tesseract/shared`). Reached from Settings →
// About → Licences. Every entry is listed whether or not its file is on this phone: the notice must
// reach the user with the download, and listing all of them needs no state.
//
// v0.37.1: each entry shows one short summary (name, credit, licence name, links) and keeps the
// full licence text and citation behind "Show licence". The licences need the text to be available
// with the app, not printed in full up front; SCOWL alone is about 250 lines.

import { useState } from 'react';
import { useRouter } from 'expo-router';

import { View, ScrollView, Pressable } from '@/tw';
import { Bloom } from '@/components/ui/bloom';
import { Group, GroupRow } from '@/components/ui/group';
import { ScreenHeader } from '@/components/ui/screen-header';
import { Text } from '@/components/ui/text';
import { MODEL_NOTICES } from '@tesseract/shared';

export default function ModelNoticesScreen() {
  const router = useRouter();
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (title: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(title)) next.delete(title);
      else next.add(title);
      return next;
    });

  return (
    <View className="flex-1 bg-background">
      <Bloom />
      <ScreenHeader title="Licences" onBack={() => router.back()} />
      <ScrollView className="flex-1" contentContainerClassName="px-4 pb-16 pt-1" showsVerticalScrollIndicator={false}>
        {MODEL_NOTICES.map((n) => {
          const expanded = open.has(n.title);
          return (
            <Group key={n.title} label={n.title} className="mb-6">
              <GroupRow>
                <Text variant="body" selectable>
                  {n.credit}
                </Text>
                <Text variant="caption" className="mt-2">
                  {n.licenceName}
                </Text>
                {n.links.map((l) => (
                  <Text key={l.url} variant="caption" className="mt-1" selectable>
                    {`${l.label}: ${l.url}`}
                  </Text>
                ))}
                <Pressable
                  onPress={() => toggle(n.title)}
                  accessibilityRole="button"
                  accessibilityState={{ expanded }}
                  className="mt-3 self-start py-1"
                >
                  <Text variant="label" className="text-primary">
                    {expanded ? 'Hide licence' : 'Show licence'}
                  </Text>
                </Pressable>
              </GroupRow>
              {expanded && n.citation ? (
                <GroupRow>
                  <Text variant="label">Please cite</Text>
                  <Text variant="mono" className="mt-1" selectable>
                    {n.citation}
                  </Text>
                </GroupRow>
              ) : null}
              {expanded ? (
                <GroupRow>
                  <Text variant="label">{n.licenceName}</Text>
                  <View className="mt-1">
                    <Text variant="mono" selectable>
                      {n.licenceText}
                    </Text>
                  </View>
                </GroupRow>
              ) : null}
            </Group>
          );
        })}
      </ScrollView>
    </View>
  );
}
