import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanSearchQuery, pickBestGenre } from './genre'

describe('genre lookup helpers', () => {
  it('strips noisy title tags cleanly', () => {
    assert.equal(cleanSearchQuery('Hey Jude (Remastered 2009) [Official Audio]'), 'Hey Jude')
    assert.equal(cleanSearchQuery('Midnight City (feat. M83 Live Version)'), 'Midnight City')
  })

  it('picks specific matching genre over unrelated or generic results', () => {
    const genre = pickBestGenre('Bohemian Rhapsody', 'Queen', [
      { artistName: 'Other Band', trackName: 'Other Song', primaryGenreName: 'Pop' },
      { artistName: 'Queen', trackName: 'Bohemian Rhapsody', primaryGenreName: 'Music' },
      { artistName: 'Queen', trackName: 'Bohemian Rhapsody (Remastered)', primaryGenreName: 'Rock' }
    ])
    assert.equal(genre, 'Rock')
  })
})
