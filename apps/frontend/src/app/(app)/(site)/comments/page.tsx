import { pageTitle } from '@contentfactory/frontend/app/page-title';
import { CommentsScreen } from '@contentfactory/frontend/components/audience-comments/comments-screen';

export const dynamic = 'force-dynamic';
export const generateMetadata = pageTitle(
  'audience_comments_title',
  'Comments'
);

export default function CommentsPage() {
  return <CommentsScreen />;
}
