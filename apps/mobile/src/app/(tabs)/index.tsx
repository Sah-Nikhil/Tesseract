import { View } from '@/tw';
import { Bloom } from '@/components/ui/bloom';
import { EmptyState } from '@/components/ui/primitives';
import { SectionTop } from '@/components/shell/section-bar';

// v0.45.1 part 1: Home's place in the frame. The day row, the month and the day's captures are part 4.
export default function HomeScreen() {
  return (
    <View className="flex-1 bg-background">
      <Bloom />
      <SectionTop />
      <View className="flex-1 justify-center pb-24">
        <EmptyState icon="calendar-outline" message="Your day goes here" hint="Swipe left for your Vault, or tap + to capture." />
      </View>
    </View>
  );
}
