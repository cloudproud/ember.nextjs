export async function getServerSideProps({ params }) {
  if (params.id === 'gone') return { notFound: true }
  if (params.id === 'broken') throw new Error('private-value')
  return { props: {} }
}

export default function Legacy() {
  return <p>legacy</p>
}
