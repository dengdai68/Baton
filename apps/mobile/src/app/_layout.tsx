import {note,startLog} from '@/workspace/crash-log';
import {useSegments} from 'expo-router';
import { ErrorState } from '@/ui/states';
// Root: theme, data cache, workspace session and toasts around one Stack.
import { compactLeadingOptions } from '@/ui/header';
import { QueryClientProvider } from '@tanstack/react-query';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider as NavigationThemeProvider } from 'expo-router';
import { useFonts } from 'expo-font';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { type ReactNode,useEffect,useRef } from 'react';
import { LogBox } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { queryClient } from '@/lib/query';
import { ThemeProvider, useTheme } from '@/theme';
import { ToastProvider } from '@/ui/toast';
import {ForegroundNotifications,usePushLifecycle} from '@/workspace/push-lifecycle';
import {useNotificationsAllowed} from '@/workspace/push';
import { SessionProvider, useSession } from '@/workspace/session';

void SplashScreen.preventAutoHideAsync();
// Known benign React Native dev warnings (native-driven animations, dev-server socket); no app action needed.
LogBox.ignoreLogs(['Sending `onAnimatedValueUpdate` with no listeners registered.', 'Sending `websocketMessage` with no listeners registered.']);

// A pending navigation transition can leave the previous detail mounted for a frame.
function WorkspaceDetail({children}:{children:ReactNode}) {
  const {active}=useSession();
  const owner=useRef(active?.id);
  return owner.current===active?.id ? children : null;
}

function Shell() {
  const notificationsOn = useNotificationsAllowed();
  usePushLifecycle();
  const [fontLoaded,fontError] = useFonts({'Noto Sans SC':require('@shared/fonts/NotoSansSC-VariableFont.ttf')});
  const { scheme, colors } = useTheme();
  const { ready, active, client, expired,loadError,retryLoad } = useSession();
  const segments=useSegments();
  const route=segments.join('/');
  useEffect(()=>{
    if(active?.installationId && client && !expired) return startLog(active.installationId,active.addedAt,client);
  },[active?.installationId,active?.addedAt,client,expired]);
  useEffect(()=>{ note('open',route.split('/')); },[route,active?.installationId,client]);
  useEffect(() => {
    if (ready && (fontLoaded || fontError)) void SplashScreen.hideAsync();
  }, [ready,fontLoaded,fontError]);
  if(loadError)return <ErrorState message={loadError} onRetry={retryLoad}/>;
  const base = scheme === 'dark' ? DarkTheme : DefaultTheme;
  const navigationTheme = {
    ...base,
    colors: { ...base.colors, primary: colors.accent, background: colors.bgCanvas, card: colors.bgCanvas, text: colors.text, border: colors.borderSubtle, notification: colors.stAttention },
  };
  return (
    <NavigationThemeProvider value={navigationTheme}>
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      {/* Detail screens (task workspace, conversations, editors) live on this root
          stack above the tab bar, so composers sit directly on the keyboard. */}
      <Stack
        screenLayout={({route,children})=>['index','connect','pair','scan','(workspace)'].includes(route.name)
          ? children : <WorkspaceDetail>{children}</WorkspaceDetail>}
        screenOptions={{
          headerTintColor: colors.accentText,
          headerTitleStyle: { color: colors.text },
          headerShadowVisible: false,
          headerBackButtonDisplayMode: 'minimal', ...compactLeadingOptions(),
          contentStyle: { backgroundColor: colors.bgCanvas },
        }}
      >
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="connect" options={{ headerShown: false }} />
        <Stack.Screen name="scan" options={{ headerShown: false, presentation: 'fullScreenModal' }} />
        <Stack.Screen name="pair" options={{ headerShown: false }} />
        <Stack.Screen name="(workspace)" options={{ headerShown: false }} />
        <Stack.Screen name="task/console" options={{ headerShown: false, presentation: 'modal' }} />
        <Stack.Screen name="chat/console" options={{ headerShown: false, presentation: 'modal' }} />
        <Stack.Screen name="task/compose" options={{ presentation: 'modal' }} />
        <Stack.Screen name="task/confirm" options={{ presentation: 'formSheet', sheetAllowedDetents: [0.8, 1], sheetGrabberVisible: true }} />
        <Stack.Screen name="chat/new" options={{ presentation: 'modal' }} />
      </Stack>
      {notificationsOn && active && !expired && <ForegroundNotifications key={active.id + active.addedAt} />}
    </NavigationThemeProvider>
  );
}

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }} onTouchStart={()=>note('touch')}>
      <ThemeProvider>
        <QueryClientProvider client={queryClient}>
          <SessionProvider>
            <ToastProvider>
              <Shell />
            </ToastProvider>
          </SessionProvider>
        </QueryClientProvider>
      </ThemeProvider>
    </GestureHandlerRootView>
  );
}
