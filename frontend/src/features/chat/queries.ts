import { useQuery } from '@tanstack/react-query';
import { q } from '../../api/queries';

/** Your chats and unread counts. */
export const useChats = () => useQuery(q.chats());
