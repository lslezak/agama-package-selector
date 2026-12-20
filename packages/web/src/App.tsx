// Startup flow (§8.2): authentication → Agama state → stage check → package data.

import {
  MutationCache,
  QueryCache,
  QueryClient,
  QueryClientProvider,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useMemo } from "react";
import { checkAuth, UnauthorizedError, UnsupportedApiError } from "./api/agama.ts";
import { AppHeader } from "./components/AppHeader.tsx";
import { LoginView } from "./components/LoginView.tsx";
import { PackagesPage } from "./components/PackagesPage.tsx";
import { ErrorView, InstallationNotice, Loading, UnsupportedAgama } from "./components/StateViews.tsx";
import { agamaKeys, useAgama } from "./hooks/useAgama.ts";
import { _ } from "./i18n.ts";

const AUTH_KEY = agamaKeys.auth;

export function createQueryClient(): QueryClient {
  const client: QueryClient = new QueryClient({
    defaultOptions: {
      queries: {
        refetchOnWindowFocus: false,
        retry: (count, error) =>
          !(error instanceof UnauthorizedError || error instanceof UnsupportedApiError) && count < 2,
      },
    },
    // A 401 anywhere: back to the login page (§8.8).
    queryCache: new QueryCache({
      onError: (e) => e instanceof UnauthorizedError && client.setQueryData(AUTH_KEY, false),
    }),
    mutationCache: new MutationCache({
      onError: (e) => e instanceof UnauthorizedError && client.setQueryData(AUTH_KEY, false),
    }),
  });
  return client;
}

function Installer() {
  const agama = useAgama();
  const products = agama.system.data?.products;
  const productId = agama.config.data?.product?.id;
  const productName = products?.find((p) => p.id === productId)?.name ?? productId;
  const stage = agama.status.data?.stage;

  let body;
  if (agama.status.error instanceof UnsupportedApiError)
    body = <UnsupportedAgama message={agama.status.error.message} />;
  else if (agama.status.error)
    body = <ErrorView error={agama.status.error} onRetry={() => void agama.status.refetch()} />;
  else if (!stage) body = <Loading />;
  // Unmounting the packages page terminates the worker and drops the model (§8.7).
  else if (stage !== "configuring") body = <InstallationNotice />;
  else body = <PackagesPage agama={agama} />;

  return (
    <div className="aps-app">
      <AppHeader product={productName} connection={agama.connection} />
      {body}
    </div>
  );
}

function Root() {
  const client = useQueryClient();
  const auth = useQuery({ queryKey: AUTH_KEY, queryFn: checkAuth, staleTime: Infinity });
  if (auth.error instanceof UnsupportedApiError) return <UnsupportedAgama message={auth.error.message} />;
  if (auth.error) return <ErrorView error={auth.error} onRetry={() => void auth.refetch()} />;
  if (auth.data === undefined) return <Loading text={_("Connecting to the installer…")} />;
  if (!auth.data) {
    return (
      <LoginView
        onLoggedIn={() => {
          // Drop data fetched without a session, then show the page.
          void client.resetQueries({ predicate: (q) => q.queryKey[0] !== AUTH_KEY[0] });
          client.setQueryData(AUTH_KEY, true);
        }}
      />
    );
  }
  return <Installer />;
}

export function App({ client }: { client?: QueryClient }) {
  const queryClient = useMemo(() => client ?? createQueryClient(), [client]);
  return (
    <QueryClientProvider client={queryClient}>
      <Root />
    </QueryClientProvider>
  );
}
