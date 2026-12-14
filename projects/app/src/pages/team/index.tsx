import { TeamManagementPage } from '@kb/web';
import Head from 'next/head';
import { useRouter } from 'next/router';

export default function TeamRoute() {
  const router = useRouter();
  const value = (name: string) => {
    const raw = router.query[name];
    return Array.isArray(raw) ? raw[0] : raw;
  };
  return (
    <>
      <Head>
        <title>团队管理</title>
      </Head>
      <TeamManagementPage
        initialTeamId={value('teamId')}
        invitationId={value('invitationId')}
        invitationToken={value('invitationToken')}
      />
    </>
  );
}
