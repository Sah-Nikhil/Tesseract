import { Ionicons } from '@expo/vector-icons';
import { useQuery } from '@tanstack/react-query';
import * as ImagePicker from 'expo-image-picker';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { KeyboardAvoidingView } from 'react-native';

import { ScrollView, TextInput, View } from '@/tw';
import { ProfileFace } from '@/components/shell/profile-face';
import { Bloom } from '@/components/ui/bloom';
import { Button } from '@/components/ui/button';
import { PressableSurface } from '@/components/ui/pressable-surface';
import { ScreenHeader } from '@/components/ui/screen-header';
import { RADIUS } from '@/components/ui/surface';
import { Text } from '@/components/ui/text';
import { getDb } from '@/db';
import { countByType } from '@/db/queries';
import { useTokens } from '@/hooks/use-tokens';
import { setProfileName, setProfilePicture, useProfile } from '@/lib/profile';
import { textSelectionColors } from '@/lib/text-selection';
import { showToast } from '@/lib/toast';

const FACE = 112;

function Count({ n, label }: { n: number; label: string }) {
  const tokens = useTokens();
  return (
    <View
      accessible
      accessibilityLabel={`${n} ${label}`}
      className="flex-1 items-center px-2 pb-[12px] pt-[14px]"
      style={{ borderRadius: RADIUS.card, borderCurve: 'continuous', backgroundColor: tokens['accent-subtle'] }}
    >
      <Text variant="title" style={{ fontVariant: ['tabular-nums'] }}>{n.toLocaleString()}</Text>
      <Text variant="detail" numberOfLines={1}>{label}</Text>
    </View>
  );
}

// v0.45.1 (user, 2026-12-29): a picture, a name and three counts. "Sign in" comes with accounts, and what
// Alfie knows comes with Alfie.
export default function ProfileScreen() {
  const router = useRouter();
  const tokens = useTokens();
  const profile = useProfile();
  // Null until something is typed: the stored name can arrive after the first frame.
  const [typed, setTyped] = useState<string | null>(null);
  const { data: counts } = useQuery({ queryKey: ['countByType'], queryFn: async () => countByType(await getDb()), staleTime: 0 });
  const of = (...types: string[]) => types.reduce((sum, type) => sum + (counts?.[type] ?? 0), 0);

  const save = (work: Promise<void>, what: string) => void work.catch(() => showToast(`Couldn't save your ${what}.`));
  const choosePicture = async () => {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: true,
      aspect: [1, 1],
      quality: 0.7,
    });
    const asset = result.assets?.[0];
    if (asset) save(setProfilePicture(asset.uri), 'picture');
  };

  return (
    <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={0} style={{ flex: 1, backgroundColor: tokens.background }}>
      <Bloom />
      <ScreenHeader title="Profile" onBack={() => router.back()} />
      <ScrollView className="flex-1" contentContainerClassName="px-5 pb-16 pt-6" keyboardShouldPersistTaps="handled">
        <View className="self-center" style={{ width: FACE, height: FACE }}>
          <ProfileFace size={FACE} />
          <PressableSurface
            onPress={() => void choosePicture()}
            scaleTo={0.9}
            hitSlop={4}
            accessibilityLabel={profile.picture ? 'Change your picture' : 'Choose a picture'}
            className="absolute items-center justify-center bg-primary"
            style={{ right: -6, bottom: -4, width: 44, height: 44, borderRadius: 22, borderWidth: 4, borderColor: tokens.background }}
          >
            <Ionicons name="camera-outline" size={19} color={tokens['primary-foreground']} />
          </PressableSurface>
        </View>

        <TextInput
          value={typed ?? profile.name}
          onChangeText={(text: string) => {
            setTyped(text);
            save(setProfileName(text), 'name');
          }}
          placeholder="Your name"
          placeholderTextColor={tokens['muted-foreground']}
          accessibilityLabel="Your name"
          autoCapitalize="words"
          autoComplete="name"
          returnKeyType="done"
          maxLength={40}
          {...textSelectionColors(tokens.primary)}
          className="mt-3 py-1 text-center text-[26px] font-bold text-foreground"
        />
        <Text variant="detail" className="text-center">Kept on this phone.</Text>
        {profile.picture ? (
          <View className="mt-1 items-center">
            <Button label="Remove picture" variant="ghost" size="sm" onPress={() => save(setProfilePicture(null), 'picture')} />
          </View>
        ) : null}

        <Text variant="label" className="mb-[9px] mt-7 text-muted-foreground">Your Vault</Text>
        <View className="flex-row gap-[9px]" style={{ opacity: counts ? 1 : 0 }}>
          <Count n={of('note')} label="Notes" />
          <Count n={of('voice_memo')} label="Voice memos" />
          <Count n={of('bookmark', 'website', 'image')} label="Links, photos" />
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
